"""How LLMJudge reads the reply of the judge model."""

import pytest

from agenticx.evaluation.llm_judge import JudgeMode, LLMJudge, MockLLMProvider


def _evaluate(response, mode=JudgeMode.BINARY):
    provider = MockLLMProvider(default_response=response)
    judge = LLMJudge(rubric="The template is filled in", mode=mode, llm_provider=provider)
    return judge.evaluate_sync("Hello {name}")


@pytest.mark.parametrize(
    ("response", "passed"),
    [
        ('{"passed": true, "reason": "ok"}', True),
        ('{"passed": false, "reason": "no greeting"}', False),
        ('{"passed": false, "reason": "the placeholder {name} was left in"}', False),
        ('{"passed": true, "reason": "returns {\\"a\\": 1}"}', True),
        ('{"passed": "false", "reason": "no greeting"}', False),
        ('{"passed": "true", "reason": "ok"}', True),
        ('{"passed": false, "reason": "x", "checks": {"greeting": false}}', False),
        ('The output has {name}.\n```json\n{"passed": false, "reason": "x"}\n```', False),
        ('{"passed": false, "reason": "the reply was cut', False),
        ("Passed", True),
        ("The output has not passed.", False),
        ("Failed", False),
    ],
)
def test_binary_verdict(response, passed):
    result = _evaluate(response)

    assert result.value is passed
    assert "parse_error" not in result.metadata


def test_unclear_reply_is_asked_again_and_does_not_pass():
    provider = MockLLMProvider(default_response="It passed the first check but failed the second.")
    judge = LLMJudge(rubric="Both checks", llm_provider=provider, retry_count=2)

    result = judge.evaluate_sync("output")

    assert result.value is False
    assert result.metadata["parse_error"] is True
    assert provider.call_count == 3


@pytest.mark.parametrize(
    ("response", "score"),
    [
        ('{"score": 0.3, "reason": "ok"}', 0.3),
        ('{"reason": "2 of 3 fields, {name} is missing", "score": 0.3}', 0.3),
        ("0.7", 0.7),
    ],
)
def test_continuous_score(response, score):
    assert _evaluate(response, JudgeMode.CONTINUOUS).value == pytest.approx(score)
