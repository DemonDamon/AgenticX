from typing import Any, Optional, Dict, List, AsyncGenerator, Generator, Union
import openai  # type: ignore
import json
import requests  # type: ignore
import aiohttp  # type: ignore
from pydantic import Field  # type: ignore
from loguru import logger  # type: ignore
from .base import BaseLLMProvider, StreamChunk
from .response import LLMResponse, TokenUsage, LLMChoice
from agenticx.memory.graph.json_compat import model_supports_enable_thinking_param
from agenticx.runtime.usage_metadata import normalize_stream_usage

# 原生请求里值得重试的状态码: 超时、限流、服务端临时故障；其余 4xx 是请求本身的问题，重试只会重复计费
_RETRYABLE_NATIVE_STATUSES = frozenset({408, 429, 500})


class _NativeClientError(Exception):
    """原生请求被服务端以不可重试的 4xx 拒绝（如 400/401/403/404）。"""


_THINK_OPEN_TAG = "<think>"
_THINK_CLOSE_TAG = "</think>"


def _iter_reasoning_delta_texts(delta: Any) -> List[str]:
    """Extract reasoning/thinking delta text from a streaming chunk delta."""
    if isinstance(delta, dict):
        rc = delta.get("reasoning_content")
        reasoning = delta.get("reasoning")
    else:
        rc = getattr(delta, "reasoning_content", None)
        reasoning = getattr(delta, "reasoning", None)
    out: List[str] = []
    if isinstance(rc, str) and rc:
        out.append(rc)
    if isinstance(reasoning, str) and reasoning and reasoning != rc:
        out.append(reasoning)
    return out


def _resolve_enable_thinking(model: str, params: Dict[str, Any]) -> Optional[bool]:
    """Return enable_thinking for hybrid Qwen models, or None when unsupported."""
    if not model_supports_enable_thinking_param(model):
        return None
    extra = params.get("extra_body")
    if isinstance(extra, dict) and "enable_thinking" in extra:
        return bool(extra["enable_thinking"])
    if "enable_thinking" in params:
        return bool(params["enable_thinking"])
    return True


def _apply_enable_thinking_to_openai_params(params: Dict[str, Any], model: str) -> Dict[str, Any]:
    """Nest enable_thinking in extra_body for OpenAI-compatible Bailian calls."""
    enabled = _resolve_enable_thinking(model, params)
    if enabled is None:
        return params
    merged = dict(params)
    merged.pop("enable_thinking", None)
    extra = dict(merged.get("extra_body") or {})
    extra["enable_thinking"] = enabled
    merged["extra_body"] = extra
    return merged


def _apply_enable_thinking_to_native_params(params: Dict[str, Any], model: str) -> None:
    """Set top-level enable_thinking on native DashScope HTTP payloads."""
    enabled = _resolve_enable_thinking(model, params)
    if enabled is None:
        params.pop("enable_thinking", None)
        return
    params["enable_thinking"] = enabled


def _close_reasoning_if_needed(reasoning_state: Dict[str, bool]) -> Optional[StreamChunk]:
    if reasoning_state.get("started") and not reasoning_state.get("closed"):
        reasoning_state["closed"] = True
        return {"type": "content", "text": _THINK_CLOSE_TAG}
    return None


def _yield_reasoning_and_content_chunks(
    delta: Any,
    reasoning_state: Dict[str, bool],
) -> Generator[StreamChunk, None, None]:
    """Forward reasoning deltas as think tags, then visible content."""
    for reasoning_delta in _iter_reasoning_delta_texts(delta):
        if not reasoning_state.get("started"):
            reasoning_state["started"] = True
            yield {"type": "content", "text": _THINK_OPEN_TAG}
        yield {"type": "content", "text": reasoning_delta}

    if isinstance(delta, dict):
        content = delta.get("content")
    else:
        content = getattr(delta, "content", None)
    if isinstance(content, str) and content:
        if reasoning_state.get("started") and not reasoning_state.get("closed"):
            reasoning_state["closed"] = True
            yield {"type": "content", "text": f"{_THINK_CLOSE_TAG}\n"}
        yield {"type": "content", "text": content}

class BailianProvider(BaseLLMProvider):
    """
    Bailian (Dashscope) LLM provider that uses OpenAI-compatible API.
    Supports the latest Bailian models through Aliyun's API.
    """
    
    api_key: str = Field(description="Bailian API key")
    base_url: str = Field(default="https://dashscope.aliyuncs.com/compatible-mode/v1", description="Bailian API base URL")
    timeout: Optional[float] = Field(default=60.0, description="Request timeout in seconds")
    max_retries: Optional[int] = Field(default=3, description="Maximum number of retries")
    temperature: Optional[float] = Field(default=0.6, description="Sampling temperature")
    client: Optional[Any] = Field(default=None, exclude=True, description="OpenAI client instance")
    
    def __init__(self, **data):
        super().__init__(**data)
        self.client = openai.OpenAI(
            api_key=self.api_key,
            base_url=self.base_url,
            timeout=self.timeout,
            max_retries=self.max_retries or 3
        )
    
    def _needs_native_request(self, model_name: str) -> bool:
        """检查是否需要使用原生HTTP请求（因为有百炼特有参数）"""
        model_lower = model_name.lower()
        return any(model in model_lower for model in ["qwen3-32b", "qwen3-8b", "qwen3-235", "qwen-plus", "qwen-turbo"])
    
    def _make_native_request(self, request_params: Dict[str, Any]) -> Any:
        """使用原生HTTP请求调用百炼API（带重试机制）"""
        import time
        
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json"
        }

        self._apply_sampling_constraints(request_params)
        _apply_enable_thinking_to_native_params(
            request_params,
            str(request_params.get("model", "") or self.model),
        )

        url = f"{self.base_url}/chat/completions"

        # Disable env proxies (HTTP(S)_PROXY, ALL_PROXY). Passing proxies={http: None,
        # https: None} does NOT work: merge_setting drops None keys, then ALL_PROXY
        # is merged via setdefault into proxies["all"], forcing SOCKSHTTPSConnectionPool.
        max_retries = self.max_retries or 3
        last_error = None
        
        for attempt in range(max_retries + 1):
            try:
                with requests.Session() as session:
                    session.trust_env = False
                    response = session.post(
                        url,
                        headers=headers,
                        json=request_params,
                        timeout=self.timeout,
                        verify=True,
                    )
                
                # 检查状态码
                if response.status_code == 200:
                    return response.json()
                elif response.status_code in _RETRYABLE_NATIVE_STATUSES:
                    # 超时/限流/500 可能是临时性的，进行重试
                    if attempt < max_retries:
                        wait_time = (2 ** attempt) * 1.0  # 指数退避：1s, 2s, 4s
                        error_text = response.text[:200] if response.text else "No error details"
                        logger.warning(f"百炼API返回{response.status_code}错误，{wait_time:.1f}秒后重试 ({attempt + 1}/{max_retries}): {error_text}")
                        time.sleep(wait_time)
                        continue
                    else:
                        error_text = response.text[:500] if response.text else "No error details"
                        raise Exception(f"百炼API返回{response.status_code}错误，已达到最大重试次数: {error_text}")
                else:
                    # 4xx 属于客户端请求问题，不做重试，直接返回详细错误
                    error_text = response.text[:1000] if response.text else "No error details"
                    if 400 <= response.status_code < 500:
                        raise _NativeClientError(f"HTTP {response.status_code}: {error_text}")
                    response.raise_for_status()
                    return response.json()
                    
            except _NativeClientError:
                # 不能落到下面的 except Exception，否则 4xx 会被当成临时故障重试
                raise
            except requests.exceptions.Timeout as e:
                last_error = e
                if attempt < max_retries:
                    wait_time = (2 ** attempt) * 1.0
                    logger.warning(f"百炼API请求超时，{wait_time:.1f}秒后重试 ({attempt + 1}/{max_retries})")
                    time.sleep(wait_time)
                    continue
                else:
                    raise Exception(f"Native Bailian API call timeout after {max_retries} retries: {str(e)}")
            except requests.exceptions.RequestException as e:
                last_error = e
                # 请求级 4xx 错误不重试
                status = getattr(getattr(e, "response", None), "status_code", None)
                if status is not None and 400 <= int(status) < 500:
                    detail = ""
                    try:
                        detail = str(getattr(e.response, "text", "")[:1000])  # type: ignore[attr-defined]
                    except Exception:
                        detail = str(e)
                    raise Exception(f"HTTP {status}: {detail}")
                if attempt < max_retries:
                    wait_time = (2 ** attempt) * 1.0
                    logger.warning(f"百炼API请求失败，{wait_time:.1f}秒后重试 ({attempt + 1}/{max_retries}): {str(e)}")
                    time.sleep(wait_time)
                    continue
                else:
                    raise Exception(f"Native Bailian API call failed after {max_retries} retries: {str(e)}")
            except Exception as e:
                last_error = e
                if attempt < max_retries:
                    wait_time = (2 ** attempt) * 1.0
                    logger.warning(f"百炼API调用异常，{wait_time:.1f}秒后重试 ({attempt + 1}/{max_retries}): {str(e)}")
                    time.sleep(wait_time)
                    continue
                else:
                    raise Exception(f"Native Bailian API call failed: {str(e)}")
        
        # 所有重试都失败了
        raise Exception(f"Native Bailian API call failed after {max_retries} retries. Last error: {str(last_error)}")
    
    async def _make_native_request_async(self, request_params: Dict[str, Any]) -> Any:
        """异步版本的原生HTTP请求"""
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json"
        }

        self._apply_sampling_constraints(request_params)
        _apply_enable_thinking_to_native_params(
            request_params,
            str(request_params.get("model", "") or self.model),
        )

        async with aiohttp.ClientSession(trust_env=False) as session:
            async with session.post(
                f"{self.base_url}/chat/completions",
                headers=headers,
                json=request_params,
                timeout=aiohttp.ClientTimeout(total=self.timeout)
            ) as response:
                if response.status != 200:
                    error_text = await response.text()
                    raise Exception(f"HTTP {response.status}: {error_text}")
                
                response_data = await response.json()
                return response_data

    def _convert_native_response(self, response_data: Dict[str, Any]) -> Any:
         """将原生响应转换为OpenAI格式的对象"""
         # 创建一个简单的对象来模拟OpenAI响应格式
         class MockResponse:
             def __init__(self, data):
                 self.id = data.get('id', '')
                 self.model = data.get('model', '')
                 self.created = data.get('created', 0)
                 self.choices = []
                 self.usage = None
                 
                 # 处理choices
                 for choice_data in data.get('choices', []):
                     choice = type('Choice', (), {})()
                     choice.index = choice_data.get('index', 0)
                     choice.finish_reason = choice_data.get('finish_reason', '')
                     
                     # 处理message
                     message_data = choice_data.get('message', {})
                     message = type('Message', (), {})()
                     message.content = message_data.get('content', '')
                     message.role = message_data.get('role', 'assistant')
                     message.tool_calls = message_data.get('tool_calls')
                     message.reasoning_content = message_data.get("reasoning_content") or message_data.get(
                         "reasoning"
                     )
                     choice.message = message
                     
                     self.choices.append(choice)
                 
                 # 处理usage
                 usage_data = data.get('usage', {})
                 if usage_data:
                     usage = type('Usage', (), {})()
                     usage.prompt_tokens = usage_data.get('prompt_tokens', 0)
                     usage.completion_tokens = usage_data.get('completion_tokens', 0)
                     usage.total_tokens = usage_data.get('total_tokens', 0)
                     self.usage = usage
         
         return MockResponse(response_data)
     
    def _apply_sampling_constraints(self, params: Dict[str, Any]) -> None:
        """Force temperature=1 for SKUs that reject other values (e.g. kimi-k3)."""
        from agenticx.llms.sampling_params import sanitize_chat_call_kwargs

        sanitize_chat_call_kwargs(
            params,
            str(params.get("model") or self.model or ""),
            provider="bailian",
        )

    def _prepare_bailian_params(self, request_params: Dict[str, Any]) -> Dict[str, Any]:
         """Handle Bailian-specific params and keep OpenAI client compatibility."""
         params = request_params.copy()
         self._apply_sampling_constraints(params)
         return _apply_enable_thinking_to_openai_params(
             params,
             str(params.get("model", "") or self.model),
         )
    
    def invoke(
        self, prompt: Union[str, List[Dict]], tools: Optional[List[Dict]] = None, **kwargs
    ) -> LLMResponse:
        """Invoke the Bailian model synchronously."""
        try:
            # Convert prompt to messages format
            if isinstance(prompt, str):
                messages = [{"role": "user", "content": prompt}]
            elif isinstance(prompt, list):
                messages = prompt
            else:
                raise ValueError("Prompt must be either a string or a list of message dictionaries")
            
            request_params = {
                "model": self.model,
                "messages": messages,
                "temperature": kwargs.get("temperature", self.temperature),
                **kwargs
            }
            
            if tools:
                request_params["tools"] = tools
            
            # 记录请求详情
            logger.info(f"发送请求到百炼API: 模型={self.model}, 温度={request_params.get('temperature', self.temperature)}, 消息数={len(messages)}")
            
            # 记录消息内容（截断长消息）
            for i, msg in enumerate(messages):
                content = msg.get('content', '')
                if isinstance(content, str):
                    content_preview = content[:200] + "..." if len(content) > 200 else content
                    logger.debug(f"📨 消息[{i}] ({msg.get('role', 'unknown')}): {content_preview}")
                else:
                    logger.debug(f"📨 消息[{i}] ({msg.get('role', 'unknown')}): [复杂内容]")
            
            if tools:
                logger.debug(f"工具数量: {len(tools)}")
            
            # 检查是否需要使用原生HTTP请求
            if self._needs_native_request(self.model):
                logger.debug("使用原生HTTP请求调用百炼API")
                response_data = self._make_native_request(request_params)
                # 将原生响应转换为OpenAI格式的对象
                response = self._convert_native_response(response_data)
            else:
                # 使用OpenAI客户端
                final_params = self._prepare_bailian_params(request_params)
                logger.trace(f"完整请求参数: {json.dumps(final_params, ensure_ascii=False, indent=2)}")
                
                if self.client is None:
                    raise ValueError("Client not initialized")
                
                logger.debug(f"正在调用百炼API: 参数={list(final_params.keys())}")
                response = self.client.chat.completions.create(**final_params)
            
            # 记录响应详情
            logger.info("✅ 百炼API响应成功")
            if hasattr(response, 'usage') and response.usage:
                logger.debug(f"Token使用: 输入={response.usage.prompt_tokens}, 输出={response.usage.completion_tokens}, 总计={response.usage.total_tokens}")
            
            if hasattr(response, 'choices') and response.choices:
                choice = response.choices[0]
                if hasattr(choice, 'message') and choice.message:
                    content = choice.message.content or ""
                    content_preview = content[:300] + "..." if len(content) > 300 else content
                    logger.debug(f"响应内容: {len(content)}字符 - {content_preview}")
            
            # 记录完整响应（trace级别）
            logger.trace(f"完整API响应: {response}")
            
            parsed_response = self._parse_response(response)
            logger.debug(f"✨ 响应解析完成")
            return parsed_response
        except Exception as e:
            logger.error(f"❌ 百炼API调用失败: {str(e)}")
            raise Exception(f"Bailian API call failed: {str(e)}")
    
    async def ainvoke(
        self, prompt: Union[str, List[Dict]], tools: Optional[List[Dict]] = None, **kwargs
    ) -> LLMResponse:
        """Invoke the Bailian model asynchronously."""
        try:
            # Convert prompt to messages format
            if isinstance(prompt, str):
                messages = [{"role": "user", "content": prompt}]
            elif isinstance(prompt, list):
                messages = prompt
            else:
                raise ValueError("Prompt must be either a string or a list of message dictionaries")
            
            request_params = {
                "model": self.model,
                "messages": messages,
                "temperature": kwargs.get("temperature", self.temperature),
                **kwargs
            }
            
            if tools:
                request_params["tools"] = tools
            
            # 检查是否需要使用原生HTTP请求
            if self._needs_native_request(self.model):
                response_data = await self._make_native_request_async(request_params)
                response = self._convert_native_response(response_data)
                return self._parse_response(response)
            else:
                async_client = openai.AsyncOpenAI(
                    api_key=self.api_key,
                    base_url=self.base_url,
                    timeout=self.timeout,
                    max_retries=self.max_retries or 3
                )
                
                # 处理百炼特定参数
                final_params = self._prepare_bailian_params(request_params)
                
                response = await async_client.chat.completions.create(**final_params)
                return self._parse_response(response)
        except Exception as e:
            raise Exception(f"Bailian API async call failed: {str(e)}")
    
    def stream(self, prompt: Union[str, List[Dict]], **kwargs) -> Generator[str, None, None]:
        """Stream the Bailian model's response synchronously."""
        try:
            # Convert prompt to messages format
            if isinstance(prompt, str):
                messages = [{"role": "user", "content": prompt}]
            elif isinstance(prompt, list):
                messages = prompt
            else:
                raise ValueError("Prompt must be either a string or a list of message dictionaries")
            
            request_params = {
                "model": self.model,
                "messages": messages,
                "temperature": kwargs.get("temperature", self.temperature),
                "stream": True,
                **kwargs
            }
            self._apply_sampling_constraints(request_params)

            if self.client is None:
                raise ValueError("Client not initialized")
                
            response_stream = self.client.chat.completions.create(**request_params)
            
            for chunk in response_stream:
                if chunk.choices and chunk.choices[0].delta.content:
                    yield chunk.choices[0].delta.content
        except Exception as e:
            raise Exception(f"Bailian API stream call failed: {str(e)}")

    def stream_with_tools(
        self,
        prompt: Union[str, List[Dict]],
        tools: Optional[List[Dict]] = None,
        **kwargs: Any,
    ) -> Generator[StreamChunk, None, None]:
        """Stream content/tool-call deltas in a normalized chunk format."""
        try:
            if isinstance(prompt, str):
                messages = [{"role": "user", "content": prompt}]
            elif isinstance(prompt, list):
                messages = prompt
            else:
                raise ValueError(
                    "Prompt must be either a string or a list of message dictionaries"
                )

            if self._needs_native_request(self.model):
                yield from self._stream_with_tools_native(
                    messages=messages,
                    tools=tools,
                    **kwargs,
                )
                return

            request_params = {
                "model": self.model,
                "messages": messages,
                "temperature": kwargs.get("temperature", self.temperature),
                "stream": True,
                **kwargs,
            }
            stream_options = request_params.get("stream_options")
            if not isinstance(stream_options, dict):
                stream_options = {}
            stream_options["include_usage"] = True
            request_params["stream_options"] = stream_options
            if tools:
                request_params["tools"] = tools

            final_params = self._prepare_bailian_params(request_params)
            if self.client is None:
                raise ValueError("Client not initialized")

            response_stream = self.client.chat.completions.create(**final_params)
            last_finish_reason = ""
            reasoning_state = {"started": False, "closed": False}
            for chunk in response_stream:
                usage_chunk = normalize_stream_usage(getattr(chunk, "usage", None))
                if getattr(chunk, "choices", None):
                    choice = chunk.choices[0]
                    finish_reason = getattr(choice, "finish_reason", None)
                    if isinstance(finish_reason, str) and finish_reason:
                        last_finish_reason = finish_reason
                    delta = getattr(choice, "delta", None)
                    if delta is not None:
                        yield from _yield_reasoning_and_content_chunks(delta, reasoning_state)

                        tool_calls = getattr(delta, "tool_calls", None)
                        if tool_calls:
                            close_chunk = _close_reasoning_if_needed(reasoning_state)
                            if close_chunk is not None:
                                yield close_chunk
                            for tc in tool_calls:
                                idx = getattr(tc, "index", 0)
                                tc_id = getattr(tc, "id", "") or ""
                                fn_obj = getattr(tc, "function", None)
                                fn_name = (
                                    getattr(fn_obj, "name", "") if fn_obj is not None else ""
                                )
                                fn_args = (
                                    getattr(fn_obj, "arguments", "")
                                    if fn_obj is not None
                                    else ""
                                )
                                try:
                                    tool_index = int(idx)
                                except (TypeError, ValueError):
                                    tool_index = 0
                                yield {
                                    "type": "tool_call_delta",
                                    "tool_index": tool_index,
                                    "tool_call_id": str(tc_id),
                                    "tool_name": str(fn_name),
                                    "arguments_delta": "" if fn_args is None else str(fn_args),
                                }
                if usage_chunk:
                    yield {"type": "usage", "usage": usage_chunk}
            close_chunk = _close_reasoning_if_needed(reasoning_state)
            if close_chunk is not None:
                yield close_chunk
            yield {"type": "done", "finish_reason": last_finish_reason}
        except Exception as e:
            raise Exception(
                f"Bailian API stream_with_tools call failed: {str(e)}"
            ) from e

    def _stream_with_tools_native(
        self,
        messages: List[Dict[str, Any]],
        tools: Optional[List[Dict]] = None,
        **kwargs: Any,
    ) -> Generator[StreamChunk, None, None]:
        """Stream with native HTTP for models needing Bailian-specific params."""
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        request_params: Dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "temperature": kwargs.get("temperature", self.temperature),
            "stream": True,
            **kwargs,
        }
        stream_options = request_params.get("stream_options")
        if not isinstance(stream_options, dict):
            stream_options = {}
        stream_options["include_usage"] = True
        request_params["stream_options"] = stream_options
        if tools:
            request_params["tools"] = tools
        self._apply_sampling_constraints(request_params)
        _apply_enable_thinking_to_native_params(request_params, self.model)

        url = f"{self.base_url}/chat/completions"
        timeout = kwargs.get("timeout", self.timeout)
        last_finish_reason = ""
        reasoning_state = {"started": False, "closed": False}

        with requests.post(
            url,
            headers=headers,
            json=request_params,
            timeout=timeout,
            stream=True,
            verify=True,
        ) as response:
            if response.status_code != 200:
                error_text = response.text[:1000] if response.text else "No error details"
                raise Exception(f"HTTP {response.status_code}: {error_text}")
            for raw_line in response.iter_lines(decode_unicode=True):
                if not raw_line:
                    continue
                line = str(raw_line).strip()
                if not line.startswith("data:"):
                    continue
                payload_text = line[5:].strip()
                if not payload_text or payload_text == "[DONE]":
                    continue
                try:
                    payload = json.loads(payload_text)
                except Exception:
                    continue
                choices = payload.get("choices") if isinstance(payload, dict) else None
                usage_chunk = normalize_stream_usage(
                    payload.get("usage") if isinstance(payload, dict) else None
                )
                if choices:
                    choice = choices[0] if isinstance(choices[0], dict) else {}
                    finish_reason = choice.get("finish_reason")
                    if isinstance(finish_reason, str) and finish_reason:
                        last_finish_reason = finish_reason
                    delta = choice.get("delta")
                    if isinstance(delta, dict):
                        yield from _yield_reasoning_and_content_chunks(delta, reasoning_state)
                        tool_calls = delta.get("tool_calls")
                        if isinstance(tool_calls, list):
                            close_chunk = _close_reasoning_if_needed(reasoning_state)
                            if close_chunk is not None:
                                yield close_chunk
                            for tc in tool_calls:
                                if not isinstance(tc, dict):
                                    continue
                                idx_raw = tc.get("index", 0)
                                try:
                                    tool_index = int(idx_raw)
                                except (TypeError, ValueError):
                                    tool_index = 0
                                fn_obj = tc.get("function")
                                fn = fn_obj if isinstance(fn_obj, dict) else {}
                                fn_args = fn.get("arguments", "")
                                yield {
                                    "type": "tool_call_delta",
                                    "tool_index": tool_index,
                                    "tool_call_id": str(tc.get("id", "") or ""),
                                    "tool_name": str(fn.get("name", "") or ""),
                                    "arguments_delta": "" if fn_args is None else str(fn_args),
                                }
                if usage_chunk:
                    yield {"type": "usage", "usage": usage_chunk}
        close_chunk = _close_reasoning_if_needed(reasoning_state)
        if close_chunk is not None:
            yield close_chunk
        yield {"type": "done", "finish_reason": last_finish_reason}
    
    async def astream(self, prompt: Union[str, List[Dict]], **kwargs):  # type: ignore
        """Stream the Bailian model's response asynchronously."""
        try:
            # Convert prompt to messages format
            if isinstance(prompt, str):
                messages = [{"role": "user", "content": prompt}]
            elif isinstance(prompt, list):
                messages = prompt
            else:
                raise ValueError("Prompt must be either a string or a list of message dictionaries")
            
            async_client = openai.AsyncOpenAI(
                api_key=self.api_key,
                base_url=self.base_url,
                timeout=self.timeout,
                max_retries=self.max_retries or 3
            )
            
            request_params = {
                "model": self.model,
                "messages": messages,
                "temperature": kwargs.get("temperature", self.temperature),
                "stream": True,
                **kwargs
            }
            self._apply_sampling_constraints(request_params)

            response_stream = await async_client.chat.completions.create(**request_params)
            
            async for chunk in response_stream:
                if chunk.choices and chunk.choices[0].delta.content:
                    yield chunk.choices[0].delta.content
        except Exception as e:
            raise Exception(f"Bailian API async stream call failed: {str(e)}")
    
    def _parse_response(self, response) -> LLMResponse:
        """Parse OpenAI response into AgenticX LLMResponse format."""
        usage = response.usage
        from agenticx.runtime.usage_metadata import extract_cached_reasoning

        cached_tokens, reasoning_tokens = extract_cached_reasoning(usage)
        token_usage = TokenUsage(
            prompt_tokens=usage.prompt_tokens if usage else 0,
            completion_tokens=usage.completion_tokens if usage else 0,
            total_tokens=usage.total_tokens if usage else 0,
            cached_tokens=cached_tokens,
            reasoning_tokens=reasoning_tokens,
        )
        
        choices = [
            LLMChoice(
                index=choice.index,
                content=choice.message.content or "",
                finish_reason=choice.finish_reason
            ) for choice in response.choices
        ]
        
        main_content = choices[0].content if choices else ""
        reasoning_content: Optional[str] = None

        raw_tool_calls = None
        if getattr(response, "choices", None):
            msg = getattr(response.choices[0], "message", None)
            if msg is not None:
                rc_any = getattr(msg, "reasoning_content", None) or getattr(msg, "reasoning", None)
                if isinstance(rc_any, str) and rc_any.strip():
                    reasoning_content = rc_any.strip()
                tc_list = getattr(msg, "tool_calls", None)
                if tc_list:
                    raw_tool_calls = []
                    for tc in tc_list:
                        if isinstance(tc, dict):
                            raw_tool_calls.append({
                                "id": str(tc.get("id", "")),
                                "type": str(tc.get("type", "function")),
                                "function": {
                                    "name": str((tc.get("function") or {}).get("name", "")),
                                    "arguments": str((tc.get("function") or {}).get("arguments", "{}")),
                                },
                            })
                            continue
                        fn = getattr(tc, "function", None)
                        raw_tool_calls.append({
                            "id": getattr(tc, "id", ""),
                            "type": getattr(tc, "type", "function"),
                            "function": {
                                "name": getattr(fn, "name", ""),
                                "arguments": getattr(fn, "arguments", "{}"),
                            },
                        })
        
        return LLMResponse(
            id=response.id,
            model_name=response.model,
            created=response.created,
            content=main_content,
            choices=choices,
            token_usage=token_usage,
            cost=None,
            tool_calls=raw_tool_calls,
            reasoning_content=reasoning_content,
            metadata={
                "provider": "bailian",
                "api_version": "v1"
            }
        )
    
    def generate(self, prompt: str, **kwargs) -> str:
        """Generate text response from a simple prompt string.
        
        Args:
            prompt: The input prompt string
            **kwargs: Additional generation parameters
            
        Returns:
            Generated text content as string
        """
        response = self.invoke(prompt, **kwargs)
        return response.content

    def call(self, prompt: Union[str, List[Dict]], **kwargs) -> str:
        """Call method for compatibility with extractors.
        
        Args:
            prompt: The input prompt
            **kwargs: Additional parameters
            
        Returns:
            Generated text content as string
        """
        logger.debug("🔄 调用call方法（兼容性接口）")
        response = self.invoke(prompt, **kwargs)
        logger.debug(f"📤 返回文本内容，长度: {len(response.content)} 字符")
        return response.content

    @classmethod
    def from_config(cls, config: Dict[str, Any]) -> "BailianProvider":
        """Create BailianProvider from configuration dictionary."""
        return cls(
            model=config.get("model", "qwen-plus"),
            api_key=config.get("api_key"),
            base_url=config.get("base_url", "https://dashscope.aliyuncs.com/compatible-mode/v1"),
            timeout=config.get("timeout", 60.0),
            max_retries=config.get("max_retries", 3),
            temperature=config.get("temperature", 0.6)
        )

    def create_multimodal_message(self, text: str, image_url: Optional[str] = None, 
                                image_base64: Optional[str] = None) -> Dict:
        """创建多模态消息格式
        
        Args:
            text: 文本内容
            image_url: 图片URL（可选）
            image_base64: Base64编码的图片（可选）
            
        Returns:
            格式化的多模态消息
        """
        content: List[Dict[str, Any]] = [{"type": "text", "text": text}]
        
        if image_url:
            content.append({
                "type": "image_url",
                "image_url": {"url": image_url}
            })
        elif image_base64:
            content.append({
                "type": "image_url",
                "image_url": {"url": f"data:image/jpeg;base64,{image_base64}"}
            })
            
        return {"role": "user", "content": content}