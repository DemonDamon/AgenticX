# ED-020 企业门户归档产物网页 Word 段落编辑与新版本保存

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 产品代码考证于 05-capabilities 工作树分支 `feat/ed-capabilities`、提交 `44e3bbe6791f29d08e7e1f483e8160eb21b675a8`（2026-12-15）；总规划为 07-integration 树 `.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md`；`../wave0/05-review.md` 第 6 行定调「020 在线修改后重开验保存」，且 021 不依赖 020。下文行号是起草时的行号；实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。产品代码路径均以 05-capabilities 工作树根目录为基准书写。

---

## 0. 裁决记录（2026-12-15 用户确认，先于一切设计，不得回退）

1. **企业门户统一归档已关联的企业任务产物**，按版本保存并提供下载；个人文件留本机，不上传、不纳入企业归档。
2. **ED-020 首期只做网页端 Word（docx）段落编辑**；保存生成同一 `artifactId` 的新版本，旧版本保留，不得原地覆盖。
3. **冲突拒绝覆盖**：保存时预期基版不是门户最新版本即整单拒绝，不写任何新版本，前端保留当前编辑草稿。
4. **归档底座归 ED-082**（另行规划实施中）：稳定 `artifactId`、分版本字节存储、版本号分配、完整 SHA-256、跨端下载由 082 提供；本项只做消费方，不自建归档存储。
5. **旧假设全部废止并从本计划删除**：桌面优先、桌面本地原路径回写、路径即身份、16 位截断哈希作身份、桌面中继取字节、桌面 UI 为最低验证场景。已关联企业任务产物的权威副本在门户归档，不在本机工作区；本机同名文件既不作保存目标，也不作冲突判据。
6. **版本写入幂等收敛**：本项与 ED-082 的版本追加统一以稳定 `operationId` 加请求指纹去重（第 4.1、5.2、5.3 节定死五种情形）；提交后断网不能承诺零写入，前端保留草稿并以同一操作查询确认，不得在未确认时生成新操作或报已保存。
7. **021 分享快照与编辑隔离**：ED-021 分享在创建时刻钉住 `(artifactId, version, sha256)` 旧版本快照，本项产生的新版本不进入既有分享；受授人视图无编辑入口、不挂载本项编辑器（第 3、5.3 节）。

**本计划当前状态：仅修订计划，不激活、不实施。** ED-082 的消费接口与原子校验保证未冻结前，本项不得接真实归档数据；仅 `docx-paragraphs` 纯函数与假存储接缝测试可在第 5 节边界内先行（实施另行取得授权后进行，本轮不写任何产品代码）。

## 1. Goal

在企业门户网页打开一个已归档企业任务的 Word 产物、修改其中一个段落并保存为同一 `artifactId` 的新版本，刷新、重开与下载读到的都是新版本字节且旧版本仍可下载，版本冲突时拒绝覆盖并保留编辑草稿。

```mermaid
flowchart LR
  U["门户用户"] --> E["网页段落编辑器"]
  E -->|"GET 版本与段落（baseVersion + 完整 sha256）"| P["门户编辑路由"]
  P -->|"按 artifactId 读字节"| A["ED-082 归档存储"]
  E -->|"POST 段落改字节 + baseVersion/baseSha256 + operationId"| P
  P -->|"原子追加新版本（操作幂等去重）"| A
  A -->|"新版本号 + 新完整 sha256"| P
  U -->|"下载指定版本"| A
```

## 2. 根因与证据

对应主规划 G-03、G-04（总规划第 1.2 节）。根因不是「缺一个编辑器界面」一句话：门户现有产物链只有深研文本产物与用户上传附件两条链，均没有「稳定产物身份 + 分版本二进制 + 段落编辑」的产品面；上一版计划把最低场景放在桌面本地回写，与本次裁决的门户统一归档直接冲突，故整体替换。逐项事实如下（05-capabilities 工作树，只读考证）：

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 门户普通会话产物列表与详情是深研文本链：列表只映射 `id,path,title,kind,mimeType,byteSize,createdAt,runId`，无 `artifactId/version/sha256`；详情返回文本信封 `data.artifact`（含字符串 `content`） | `enterprise/apps/web-portal/src/app/api/chat/sessions/[sessionId]/artifacts/route.ts` 的 `GET`；`enterprise/apps/web-portal/src/app/api/chat/artifacts/[id]/route.ts` 的 `GET` | 列表 36–53；详情 8、24、30–35 |
| 深研文本存储以字符串存行、超 512KB 截断、同一 `(sessionId,path)` 冲突即覆盖更新——既不存二进制原件，也没有版本链，不能拿来存 docx 或冒充归档版本存储 | `enterprise/apps/web-portal/src/lib/deep-research/artifact-store.ts` 的 `MAX_ARTIFACT_BYTES`、`truncateContent`、`createSqlStore().write` 的 `onConflictDoUpdate`/`onDuplicateKeyUpdate` | 11、52–66、180–235 |
| 门户 docx 现有能力只有只读文本提取（`mammoth.extractRawText`），无段落枚举、无回写：`extractDocx` 仅供附件解析 | `enterprise/apps/web-portal/src/lib/attachment-parse.ts` 的 `extractDocx`、`parseAttachmentFile` docx 分支 | 41–44、91–92 |
| 门户二进制范式存在但只是上传附件：`put` 每次生成新 `ulid` 并算完整 SHA-256 落盘，`openStream` 流式读回，含临时文件加 `rename`；无稳定产物身份、无版本递增、无任务归属，与归档版本存储不是一回事，只能作实现参照，不能直接复用为 ED-082 存储冒充版本链 | `enterprise/apps/web-portal/src/lib/attachments/original-store.ts` 的 `sha256Hex`、`writeFsBlob`、`createSqlStore().put`、`openStream` | 70–72、117–123、209–250、278–283 |
| 门户二进制下载已有可参照的流式响应面：同源校验后以节点流转 Web 流返回，带 `Content-Length` 与 `Content-Disposition`，`runtime` 为 nodejs | `enterprise/apps/web-portal/src/app/api/chat/attachments/[id]/route.ts` 的 `GET`、`contentDisposition` | 8、14–17、39–56 |
| 前端文件面板是文本语义：`fetchArtifactText` 取 JSON `content` 并经展示变换后以文本 Blob 下载，docx 二进制走此路会被文本化损坏；面板 props 以 `sessionId` 与深研 lane 组织，无任务归档产物入口 | `enterprise/features/chat/src/components/molecules/DeepResearchFilesPanel.tsx` 的 `DeepResearchFilesPanelProps`、`downloadTextFile`、`fetchArtifactText`；挂载点 `MachiChatView.tsx` 的 `DeepResearchFilesPanel` 与 `MessageList.tsx` 的宿主分支 | props 42–58；750–788；挂载 1484、1494 |
| ED-018 的 docx 生成只用 `add_paragraph(纯文本)` 逐段追加（标题与各段均为纯字符串参数），产物段落是可证明的简单正文形态：单段单运行、单文本节点、无人工run 切分——首期可编辑白名单以此形态为下界，不信任来源声明、只认 XML 结构终判 | `agenticx/tools/office_generation.py` 的 `generate_docx`（`document.add_paragraph(spec["title"])` 与逐行 `add_paragraph(line)`） | 165–172（168、170） |
| docx 编辑所需依赖门户侧已在：`jszip` 解包、`@xmldom/xmldom` 解析 XML；现有 `pptx-text.ts` 已有拒绝 DOCTYPE 的严格 XML 解析范式可照抄；既有调用均为异步（`await JSZip.loadAsync(buffer)`、`generateAsync`），新函数签名必须同为异步，禁止写成同步；`mammoth` 只读提取不可用于回写 | `enterprise/apps/web-portal/package.json` 的 `dependencies`；`enterprise/apps/web-portal/src/lib/pptx-text.ts` 的 `parseXml`；`attachment-parse.ts` 的 `extractPptx` | package.json 29、31、33；pptx-text 10–18；attachment-parse 59 |
| 企业任务的办公产物当前没有门户字节通道：生产在桌面 Studio、托管运行时无产物端点（ED-082 计划第 2 节结论），故本项一切真实数据路径以 082 归档接口就位为前置 | ED-082 计划 `.cursor/plans/pending/2026-12-15-ed-082-portal-artifacts.plan.md` 第 2、5.4 节；主规划 G-03、G-04 | 见左列 |

结论：本项交付面 = 门户编辑器 + 门户编辑路由（段落改字节）+ 消费 082 的版本追加接口；归档底座、稳定身份、版本分配、下载端点全部归 082。任何把深研文本链、附件原件链或桌面本地文件当作归档版本存储的做法一律禁止。

## 3. In scope / Out of scope

### In scope（ED-082 接口冻结后实施，本轮只修订计划）

- 消费 ED-082 归档接口：按稳定 `artifactId` 读取指定版本字节与元数据（独立版本号、完整 64 位小写十六进制 `sha256`、`size`、`mimeType`），读取行为与请求头中的版本、哈希一致。
- 网页段落编辑：列出 Word 正文段落（可编辑与不可编辑分类明示），单段改文本，保存为同一 `artifactId` 的新版本（版本号由归档侧递增，本项不自选新版本号）。
- 服务端段落改字节与保真门：首期只放行简单正文段落白名单（第 5.1 节结构终判），只改目标段唯一文本节点；多样式、多 run 与一切复杂结构默认拒绝，不得连带修改非目标段落、样式与其他包条目，改后以解压对照与重读样本自检（第 6 节 AC-4）。
- 冲突、幂等与失败语义：基版（`baseVersion` + 完整 `baseSha256`）与归档最新版本原子校验不一致即拒绝且不产生新版本；同一保存意图以稳定 `operationId` 加请求指纹与 082 收敛去重（重复提交、响应丢失重试返回既有结果，同操作不同内容拒绝）；提交后断网为结果未确认态，保留草稿并查询确认，不承诺零写入；全部未确认与失败路径不显示已保存。
- 一致性取证：保存后刷新页面、关闭重开、按新版本与旧版本分别下载，逐项复算 SHA-256 与登记值全等。

### Out of scope

- ED-082 的归档底座本身：任务产物入档触发、稳定 `artifactId` 签发、版本存储结构与迁移、字节保留与删除策略、上传面与设备鉴权——全部归 082，本项不建表、不建存储目录、不定义入档规则。
- 个人文件与本机文件：不上传、不编辑、不以本机路径作身份或判据；接口拒绝一切文件路径字段（见 FR-7）。
- 非 Word 格式编辑：xlsx、pptx、pdf、image 首期不提供编辑入口，只允许按 082 既有面展示或下载（若有）；`.doc` 老格式不在首期范围。
- 多人实时协作、分享链接、强制覆盖、修订痕迹与批注编辑：不做；冲突只拒绝并保留草稿，不设计合并协议。ED-021 分享查看另行立项且不依赖本项：分享快照在创建时刻钉住旧版本 `(artifactId, version, sha256)`，本项新版本不进入既有分享，受授人只有预览与（获单独授权时）下载、无编辑入口。
- 桌面端编辑器、桌面本地回写、桌面中继取字节：随裁决废止，不实施。
- 主规划第 3.2 节非目标：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以假存储单测冒充真实归档联验、不预建原生应用。

## 4. 契约引用

总规划第 5 节冻结契约原样照抄字段，本项实现 C-01、C-02、C-03 的证据与对齐口径：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-020`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。本项 `artifact_refs` 每项写 `<artifactId>@v<version>#sha256:<64位完整小写十六进制>`，版本号与完整哈希取自 082 登记值，16 位截断哈希形式废止、不得再用。
- C-03：环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 `blocked`。不得存凭据或原始业务数据。
- `wave0/05-review.md` 第 6 行：020 在线修改后重开验保存；021 由另一授权用户查看，不依赖 020 或 087，也不强制公开链接。

### 4.1 与 ED-082 的职责边界（消费契约，082 冻结后生效）

| 侧 | 负责 | 不负责 |
| --- | --- | --- |
| ED-082 归档底座 | 已关联企业任务产物入档；签发跨版本稳定的 `artifactId`；每版独立版本号（正整数、成功追加时递增）；每版完整 `sha256` 与 `size`；分版本字节存储且旧版不被覆盖；按 `artifactId` 与版本号读取字节；版本列表；指定版本下载；租户、用户与任务归属校验；**原子追加**：单事务内校验最新版本号与完整哈希等于基版后追加新版本，校验不一致整单拒绝；**操作幂等记录**：以 `(artifactId, operationId)` 为唯一键记录成功创建的请求指纹与结果版本（与 082 摄入幂等键分工不混用，见下条），查询不到已记录操作不充作成功 | 段落解析与改字节；编辑器界面；`operationId` 与请求指纹的生成（归本项客户端与门户路由） |
| ED-020 本项 | 段落枚举与可编辑分类；单段改字节；保真拒绝判定；生成稳定 `operationId` 并计算请求指纹；门户编辑路由将「基版 + 改后字节 + 操作标识」交给 082 原子追加；结果未确认时以同一操作查询确认；网页编辑器与冲突、失败、修订后刷新状态；保存前后哈希与下载一致性取证 | 入档规则；`artifactId` 签发；版本号自选；存储结构与迁移；下载端点实现（消费 082 的） |

082 侧接口形态（路由名与存储方法名由 082 冻结）必须向本项提供以下能力，缺任一项即整项 `blocked`，不得在门户层自搭替身：

1. 读取一个版本：入参 `artifactId` 与可选 `version`（省略为最新版），返回元数据 `artifactId, version, sha256, size, mimeType, title` 与该版字节。
2. 版本列表：入参 `artifactId`，返回全部版本 `[{version, sha256, size, createdAt}]` 按版本号升序，旧版条目在新版追加后仍在列。
3. 原子追加新版本（带基版与操作幂等）：入参 `artifactId`、`baseVersion`、`baseSha256`（完整 64 位）、`operationId`、`requestFingerprint`、新字节与元数据。082 侧单事务语义定死为：先按 `(artifactId, operationId)` 查已记录操作——同指纹返回既有创建结果（`deduplicated=true`，不新增版本）；不同指纹整单拒绝、无写入；无记录时再校验最新版本号等于 `baseVersion` 且最新完整哈希等于 `baseSha256`，全等才追加新版并在同一事务记录该操作与指纹，任一不等拒绝且不写并返回现行 `currentVersion` 与现行完整哈希（字段名随本项统一为 `currentVersion/currentSha256`，082 冻结稿只能改路由与存储方法名、不得另造同义字段名）。本项编辑路由不得以「先读后写」两步调用冒充原子校验。被拒绝的操作（基版冲突、保真拒绝）不写入操作记录。
4. 指定版本下载：按 `artifactId` 与 `version` 流式返回字节，响应含内容长度与附件处置文件名，并回带版本号与完整哈希响应头（头名由 082 冻结，建议 `X-Artifact-Version`、`X-Artifact-Sha256`）。
5. 操作结果查询：入参 `artifactId` 与 `operationId`，返回三态之一——已创建（创建版本号与该版完整哈希）、未记录（该操作从未成功追加）、不存在或非本人（`40401`，不区分）。前端在提交后断网的结果未确认态以此查询收敛（第 5.3 节），不以重新读取最新版猜测是否已写入。

基版与段落摘要的内外映射全程同名：客户端请求字段、`GET` 响应字段、082 追加入参与操作记录字段统一为 `baseVersion`（正整数）、`baseSha256`（完整 64 位小写十六进制）。`paragraphTextSha256`（段落原文 UTF-8 字节的完整 SHA-256，由枚举 `w:t` 文本原样计算、不修剪空格）只在门户编辑路由与客户端之间传递并复核，082 存储层不保存该段落摘要、只据请求指纹去重——请求指纹由门户路由按 `artifactId, baseVersion, baseSha256, paragraphIndex, paragraphTextSha256, newText` 六元组（键按字母序的规范 JSON 文本、UTF-8 字节）算完整 SHA-256，不含 `operationId` 本身或重打包后的文件哈希。082 规划的 `(租户, 会话, operationId)` 摄入键只服务入档重放，与租户内 `(artifactId, operationId)` 编辑追加的操作幂等分立、不得互相顶替。

## 5. 改动清单

实施树为 05-capabilities 工作树。082 接口未冻结的时点只允许做 5.1 的纯函数与其测试；5.2–5.4 在消费契约（第 4.1 节四项能力）冻结后实施。每处写明改之前与改之后，锚点以函数或类名为准。

### 5.1 Word 段落改字节纯函数（新文件，082 冻结前可先行）

- 位置：新建 `enterprise/apps/web-portal/src/lib/task-artifacts/docx-paragraphs.ts`；XML 解析照抄 `pptx-text.ts` 的 `parseXml`（10–18 行）的拒绝 DOCTYPE 与分级错误范式；解包与打包用既有 `jszip` 依赖（`loadAsync`、`generateAsync` 均为异步），不新增依赖。
- 改之前：门户无 docx 段落枚举与回写能力，只有 `attachment-parse.ts` 的只读文本提取。上一版「把全段文本塞入第一处 `w:t` 再清空其余节点」的写法已废止：多 run 混排时其余样式区段会被改成第一片样式，保留空节点属性不等于保真——只保留下述单 run 白名单路径。
- 改之后导出四件套，全部纯函数（入参出参均为字节与纯数据；`JSZip` 解包与打包决定签名为异步）：
  - `listDocxParagraphs(buffer: Buffer | Uint8Array): Promise<DocxParagraph[]>`：`await JSZip.loadAsync(buffer)` 解包后只读 `word/document.xml`，按文档顺序枚举**正文直属段落**（下述白名单第 1 条），每项 `{paragraphIndex, text, paragraphTextSha256, editable, rejectReason?}`；`text` 为白名单段的唯一 `w:t` 文本原样（不拼接、不修剪），不可编辑段按同一规则取其首个后代 `w:t` 文本作只读展示（取不到为空串）；`paragraphIndex` 只计正文直属 `w:p`（含不可编辑与空段），从 0 起。
  - `applyDocxParagraphEdit(buffer: Buffer | Uint8Array, edit: {paragraphIndex: number, paragraphTextSha256: string, newText: string}): Promise<Buffer>`：重新解包与解析，断言目标段仍为白名单段且其文本摘要与 `paragraphTextSha256` 逐字相等（不等即抛段落已变更错误），随后**只改写该段唯一 `w:t` 的文本节点**——不动所在 `w:r` 的 `w:rPr`、不动 `w:pPr`、不增删任何元素；`newText` 带首尾空白时在该 `w:t` 上置 `xml:space="preserve"`（XML 命名空间属性），无首尾空白时移除该属性。打包时其余条目以解压字节原样重填，`generateAsync({type: "nodebuffer", compression: "DEFLATE"})` 输出。返回前自检（见下对照口径），任一项不符抛保真错误、不返回字节。
  - `sha256Hex(buffer: Buffer | Uint8Array): string`：同步以 `node:crypto` `createHash("sha256")` 算完整 64 位小写十六进制（同 `original-store.ts` 70–72 行范式）；`paragraphTextSha256` 即对枚举文本 UTF-8 字节调用本函数。
  - 历史注记：`edit` 入参刻意只收 `paragraphTextSha256` 而非原文（对外契约第 4.1 节映射）；函数内以重算摘要比对，不接受调用方自述原文。

- **简单正文段落白名单（结构终判，命中全部才可编辑；下界为 ED-018 `add_paragraph` 纯文本段的 XML 形态）**：元素识别一律按「命名空间 URI 等于 WordprocessingML 主命名空间 `http://schemas.openxmlformats.org/wordprocessingml/2006/main` 且 `localName` 命中」，前缀无关（`w:`、`word:` 等任意前缀绑到该 URI 均识别；同名元素绑到其他 URI 不按目标元素计、但落入白名单外结构即拒绝）。依次判定：
  1. 段落 `w:p` 是 `w:body` 的直属子元素（页眉、页脚、文本框、脚注、尾注、表格单元格、超链接、`w:sdt`、自定义 XML 内的段落一律不枚举，不在 `paragraphIndex` 计数内）。
  2. 段内元素子节点（忽略空白文本节点）只允许至多一个居首的 `w:pPr` 与恰一个 `w:r`，顺序与数量均不得超出；`w:pPr` 内容原样保留、不修改（段落样式与段落标记运行属性均不在改写面内）。
  3. 唯一 `w:r` 的元素子节点只允许至多一个居首的 `w:rPr` 与恰一个 `w:t`；`w:rPr` 原样保留——单 run 下改唯一 `w:t` 文本不改变任何样式归属，这正是放行依据。
  4. 目标段整棵子树不得出现下列任一元素（按主命名空间识别）：`w:hyperlink`、`w:smartTag`、`w:fldSimple`、`w:instrText`、`w:fldChar`、`w:drawing`、`w:pict`、`w:object`、`w:txbxContent`、`m:oMath`、`m:oMathPara`（公式，主命名空间为数学命名空间、按其 URI 与 `localName` 双判）、`w:bookmarkStart`、`w:bookmarkEnd`、`w:commentRangeStart`、`w:commentRangeEnd`、`w:ins`、`w:del`、`w:moveFrom`、`w:moveTo`、`w:proofErr`、`w:permStart`、`w:permEnd`、`w:ruby`、`w:footnoteReference`、`w:endnoteReference`、`w:sym`、`w:tab`、`w:br`、`w:cr`、`w:noBreakHyphen`、`w:lastRenderedPageBreak`、`w:annotationRef`。多 run（两个及以上 `w:r`）、run 内多 `w:t` 或其他子元素、段内 `w:t` 元素直挂（不在 `w:r` 内）一律落白名单外。
  5. 包级拒绝（与目标段无关、整文档拒绝编辑）：无 `word/document.xml`、其内容含 DOCTYPE、包内含 `word/comments.xml`（批注）或 `word/footnotes.xml`/`word/endnotes.xml` 中任一非空者、文档任意位置存在修订元素（`w:ins`/`w:del` 及 move 系列）。样式定义本身（`word/styles.xml`）不构成拒绝——白名单段的 `w:pPr`/`w:rPr` 原样保留即保真，样式表条目在解压对照中逐字节不变。
  6. 不可编辑段仍在 `listDocxParagraphs` 中以 `editable=false` 与稳定 `rejectReason` 码（如 `multi-run`、`complex-structure`、`no-text`、`package-feature`、`outside-body` 不枚举故无此码）返回，界面只读展示，永不进入保存请求。
- **改后自检与解压对照口径（`applyDocxParagraphEdit` 返回前与测试共用）**：把改前、改后两包各自解压为条目名到字节的映射，断言条目名集合全等；除 `word/document.xml` 外每个条目的解压字节逐字节全等。`document.xml` 按树对照：两棵树在剔除「目标段唯一 `w:t` 的文本内容与其 `xml:space` 属性」后，元素（命名空间 URI 加 `localName`）、属性集合与值（属性按命名空间 URI 加 `localName` 排序后逐项比）、文本节点逐项全等——即非目标结构、样式引用与全部段落属性零改动。自检未过抛保真错误，路由映射 `42201` 且不调用存储。
- **真实合成样本重读（测试口径，见 AC-4）**：样本不取真实用户文档，用内存合成的最小 docx 到字节（`JSZip` 组包：`[Content_Types].xml`、`_rels/.rels`、`word/document.xml`、`word/styles.xml` 至少），其中 ED-018 形态样本逐字照 `office_generation.py` 165–172 的 `add_paragraph` 产物结构（`w:body` 下 `w:p/w:r/w:t`，含一段带首尾空格文本）；改后以同一 `listDocxParagraphs` 重读输出包，断言目标段文本等于 `newText`、其余段文本与改前全等、目标段 `xml:space` 属性在带首尾空白时为 `preserve`。

### 5.2 门户编辑路由（新建两文件，消费 082）

- 位置：新建 `enterprise/apps/web-portal/src/app/api/chat/task-artifacts/[artifactId]/route.ts` 的 `GET` 与同级 `versions/route.ts` 的 `POST`；鉴权照抄现行产物路由：`getSessionFromCookies()` 取会话，无会话返回 `40101`，参数错误 `40001`，不存在或非本人 `40401`。
- 改之前：门户无任务归档产物的读取与保存路由，现有 `[id]` 路由只服务深研文本信封。
- 改之后：
  - `GET` 入参 `artifactId` 与可选查询 `version`（正整数，省略为最新版）；经 082 读取能力取字节与元数据，`await` 5.1 枚举段落，返回 `{artifactId, version, sha256, size, mimeType, title, paragraphs}`（每段含 `paragraphTextSha256`，见 4.1 映射）；`version` 或 `sha256` 与 082 登记不符即按失败处理，不降级返回（真实字节哈希由响应前在 5.1 算出并与登记的完整哈希逐字比对，不符返 `40901`、见 5.4）。另在同路由文件导出操作查询处理（`GET` 带 `operationId` 查询参数时走 4.1 第 5 项能力转发，返回已创建版本或未记录，不枚举段落）。
  - `POST versions` 请求体只允许六字段白名单 `{operationId, baseVersion, baseSha256, paragraphIndex, paragraphTextSha256, newText}`，出现白名单外字段或任何路径字段一律 `40001` 拒绝；`baseSha256` 与 `paragraphTextSha256` 必须匹配 `^[0-9a-f]{64}$`，`baseVersion`、`paragraphIndex` 必须为非负整数且 `baseVersion` 为正整数，`operationId` 必须为 1–64 字符的标识串（字母、数字、`-`、`_`），`newText` 约束见第 10 节已决默认（长度 1–10000 字符、去首尾空白后非空、不含换行与制表及控制字符）。处理序固定：校验登录与归属 → 按第 4.1 节公式算 `requestFingerprint` → 经 082 读取 `baseVersion` 指定版字节 → 复算其完整哈希并与 `baseSha256` 逐字比对（不符返 `40901`）→ `await` 5.1 枚举并复算目标段摘要与 `paragraphTextSha256` 比对（不符返 `40901`，归入陈旧基版家族）→ 白名单保真判定（命中返 `42201`）→ `await applyDocxParagraphEdit` 改字节并通过自检 → 算新完整哈希 → 经 082 原子追加接口（`baseVersion`、`baseSha256`、`operationId`、`requestFingerprint`、新字节）→ 按其终态映射响应：新建返 `201 {artifactId, version, sha256, size}`；同操作同指纹已创建返 `200` 同体加 `deduplicated: true`；同操作不同指纹返 `40902`；基版已陈旧返 `40901` 并带现行 `currentVersion/currentSha256`。任一步抛错不返回已保存语义；存储未确认落盘前不返回 `201`。注意门户路由在改字节前**不**预查操作记录——幂等判定只由 082 原子追加单事务终态负责，避免路由层先查后写的竞态窗口（路由先读基版字节仅供改字节与指纹复核，追加时的基版原子校验仍在 082 事务内复核）。
  - 两文件均导出依赖注入工厂（如 `createGetTaskArtifactHandler(deps)`、`createPostTaskArtifactVersionHandler(deps)`，`deps` 含会话读取与 082 存储接缝），默认导出绑定真实依赖，供路由单测注入假存储；真实依赖的组装方式在 082 接口冻结时按其导出名回填，本项不自创存储实现。

### 5.3 网页编辑器组件（新文件，feature-chat 包）

- 位置：新建 `enterprise/features/chat/src/task-artifacts/TaskArtifactDocxEditor.tsx` 与同目录 `task-artifact-client.ts`；在 `enterprise/features/chat/src/index.ts` 尾部仅追加两行导出；文案键加入 `enterprise/features/chat/src/i18n/chat-copy.ts` 新增的 `taskArtifact` 命名空间（中文与英文两份对象同加，沿用第 409 行邻域的键位风格）；挂载点在 `enterprise/apps/web-portal/src/components/MachiChatView.tsx` 紧邻 `DeepResearchFilesPanel`（1484 行）处以同级并列方式挂编辑器面板，props 为 `{open, onOpenChange, sessionId, artifactId, readOnly?}`（与 `DeepResearchFilesPanelProps` 42–58 行同构加 `artifactId` 与只读位）。`readOnly=true` 时只渲染段落只读文本与下载入口（下载仍受 021 授权能力门约束，归 021），不渲染文本框与保存按钮——ED-021 受授人视图不挂本组件、只读形态亦不提供编辑入口，双重隔离。
- 改之前：门户无任务归档产物编辑面；深研面板的文本下载语义（`fetchArtifactText` 765–788 行）不承载 docx 二进制。
- 改之后组件状态机固定八态并逐项可见于界面文案：`loading`（载入段落，禁用保存）、`ready`（可编辑段落为文本框，不可编辑段落只读并明示原因）、`dirty`（已改未存）、`saving`（禁用重复提交与文本框修改）、`unknown`（请求已发出但响应丢失或网络中断，结果未确认，见下）、`saved`（显示新版本号与新完整哈希前 8 位摘要，并提供按新版本与旧版本分别下载的入口）、`conflict`（见下）、`failed`（明示失败原因码与可读信息，输入框保留草稿）。规则：非目标段落的改动不进入请求；请求体由前端以载入时的 `version` 与完整 `sha256` 组成 `baseVersion/baseSha256`，段落摘要取自 `GET` 响应的 `paragraphTextSha256`，禁止由界面拼凑路径或字节。
- **操作标识生命周期（幂等收敛的前端侧）**：组件在首次保存点击时生成 `operationId`（`crypto.randomUUID()`）并与当次请求六元组一同存入组件状态；同一草稿内容下的失败重试、结果未确认后的查询与重发**复用同一** `operationId`；草稿文本、`baseVersion/baseSha256` 或目标段任一变化即作废旧标识、下次保存生成新标识。已保存或载入最新版基线更新后同样作废旧标识。标识只存组件内存，不落 `localStorage`（第 10 节已决默认）。
- **结果未确认态（`unknown`）行为**：`fetch` 在请求发出后抛网络错误或超时即进入此态——界面明示「保存结果未确认，可能已写入新版本，请查询确认」，草稿与 `operationId` 原样保留、禁止生成新标识或直接改基线。提供「查询保存结果」动作调用 4.1 第 5 项操作查询：已创建则按该版本登记值进入 `saved`（并重新拉取最新版校准基线）；未记录则恢复 `dirty` 可再次以**同一** `operationId` 与同一载荷重发；查询本身失败则停留在 `unknown`。界面不得在此态显示已保存，也不得承诺零写入（服务端可能已在断网前完成追加）。
- 冲突态行为（`40901`，含段落摘要不符）：草稿文本原样保留在文本框；界面明示「最新已是版本 N（哈希摘要）」并提供两条显式动作——「载入最新版」仅在最新版目标段文本与草稿基线文本逐字相同时把草稿基线更新到最新版并允许再次保存（旧 `operationId` 作废）；「继续保留草稿」停留当前文本框不发请求。`40902`（同操作不同内容，本应只在标识复用错误时出现）按失败态处理并提示「本次保存未提交成功，请重新保存」，草稿保留、旧标识作废。界面不得自动重试保存、不得自动以最新版覆盖草稿。
- 保存成功后行为：`201` 或 `deduplicated=true` 的 `200` 均以响应登记值更新基线（新 `version` 与新完整 `sha256`），段落列表按新版本字节重新枚举刷新，已保存标记只在响应体通过字段校验（`artifactId` 一致、完整哈希正则通过、新建时 `version` 等于基线版本号加一、去重时 `version` 不小于基线版本号）后显示；校验不通过按 `unknown` 处理并保留草稿（此时应走查询确认而非重发新操作）。去重命中的版本若不是当前最新版，界面标注「已保存为版本 N，当前最新为版本 M」并以拉取到的最新版校准基线。
- `task-artifact-client.ts` 导出 `getTaskArtifactVersion(artifactId, version?)`、`saveTaskArtifactParagraphVersion(artifactId, payload)`、`queryTaskArtifactOperation(artifactId, operationId)`、`listTaskArtifactVersions(artifactId)`、`downloadTaskArtifactUrl(artifactId, version)` 五函数；保存函数在网络失败时向上抛专用未确认错误类型（供组件进入 `unknown`，与普通失败区分）；下载函数仅返回 082 下载路由的同源相对 URL 并由界面以链接触发，不在前端取字节拼 Blob（避免二进制被文本管线污染）。

### 5.4 错误码与成功终态约定（字段名已决，码值随 U-1 冻结）

- 沿用现行段式错误信封 `{error:{code,message}}`：`40101` 未登录、`40001` 参数错误（白名单外字段、哈希格式不符、版本号非法、`newText` 违反第 10 节已决文本约束）、`40401` 不存在或非本人（不区分两者、避免跨用户探测）。
- 新增三码：`40901` 版本冲突家族——基版（`baseVersion` 或 `baseSha256` 任一）与最新版不符、读取版字节复算哈希与登记值不符、或段落摘要 `paragraphTextSha256` 与基版字节重算不符，响应带现行 `currentVersion/currentSha256`；`40902` 操作冲突——同一 `operationId` 的请求指纹与已记录指纹不同（同操作不同内容），不写任何版本；`42201` 保真拒绝（命中 5.1 白名单外判定或自检对照未过）。`40901/42201` 的拒绝不写入操作记录；`40902` 的既有记录保持不变。
- 成功终态只有两种：新建 `201` 与去重 `200 {…, deduplicated: true}`（同操作同指纹重放，返回既有创建版本，不新增行）；其余任何响应（含网络失败、5xx、码值未知、成功体字段校验未过）一律不得显示已保存（见 5.3 未确认态）。

### 5.5 一致性取证步骤（实施完成后取证，本轮不执行）

1. 以 ED-082 已入档的同一任务 docx 为源，记录基线版 `artifactId`、版本号与完整哈希，并下载基线版复算哈希三方一致。
2. 网页打开该产物，改动一个可编辑段落保存；断言响应新版本号为基线加一、新完整哈希与下载新版复算一致，旧版下载复算仍等于基线哈希。
3. 刷新页面重开同一 `artifactId`（默认最新版），断言目标段为新文本且基线为新版本号；切换到旧版下载，断言旧字节未变。
4. 另开会话（不同 `operationId`）在保存前对同一 `artifactId` 追加一个新版本，再以旧基线保存，断言 `40901` 并带现行版本与完整哈希、无新版本生成、草稿保留、最新版下载字节未变——此即并发编辑下先到者胜、后到者被拒。
5. 以含批注或修订痕迹、多 run 多样式、公式或域的 Word 样本打开，断言编辑入口按 5.1 白名单明示不可编辑且保存动作不产生新版本；以 ED-018 形态简单段落样本（`office_generation.py` 的 `add_paragraph` 产物）改一段保存后重读，断言新文本命中（带首尾空白文本的两端空白保留）且其余段落文本、全部非目标包条目解压字节与 `document.xml` 非目标树不变。
6. 同一保存意图重复提交两次（同 `operationId`、同载荷、第二次在响应丢失后以查询或重发触发），断言只新增一个版本、第二次得去重结果且版本号与完整哈希等于第一次；再以同一 `operationId` 改动 `newText` 提交，断言 `40902` 且无新版本。
7. 提交后在响应返回前断开网络，断言界面进入结果未确认态、草稿与操作标识保留、无已保存字样；点击查询确认后断言能收敛到已创建版本（服务端已写入情形）或恢复可重发（未写入情形），全程版本数与草稿状态可对账。
8. 准备一份 ED-021 分享并钉住旧版本后，经本项产生新版本，受授人打开分享仍见旧版字节且无编辑入口；所有者侧编辑器不受影响。

## 6. FR / NFR / AC

测试文件均在实施时新建（见第 9 节白名单）；下列断言点在假存储接缝与独立复跑时逐项核对，假存储通过不等于分项 `passed`，真实归档联验以 5.5 与 C-01 记录为准。

- **FR-1 读取已归档 Word 并枚举段落**：WHEN 用户在门户打开已关联企业任务的 docx 归档产物，THEN 界面载入最新版或指定版本的段落列表，每项带可编辑标记，且请求展示的基线版本号与完整哈希与 082 登记值一致。
  - AC-1.1：`enterprise/apps/web-portal/src/app/api/chat/task-artifacts/[artifactId]/route.test.ts::test_get_latest_version_enumerates_paragraphs`：假存储返回已知 docx 字节两版，断言默认取最新版、`version` 与完整 `sha256` 等于登记值、`paragraphs` 只计正文直属段且段数与文本正确、每段 `paragraphTextSha256` 等于对该段文本 UTF-8 字节的独立复算、不可编辑段 `editable=false` 且带原因。
- **FR-2 单段保存为同一产物新版本**：WHEN 用户改动一个可编辑段落并保存且基版为最新版，THEN 生成同一 `artifactId` 的新版本（版本号加一），旧版本字节保持不变，新版本完整哈希等于改后字节复算值。
  - AC-2.1：`enterprise/apps/web-portal/src/app/api/chat/task-artifacts/[artifactId]/versions/route.test.ts::test_save_paragraph_creates_next_version`：断言 `201` 响应 `artifactId` 不变、`version` 等于基线加一、`sha256` 为 64 位小写十六进制且等于对假存储新字节的复算、假存储中旧版字节逐字节未变、目标段新文本命中且其余段文本不变。
  - AC-2.2：`enterprise/apps/web-portal/src/app/api/chat/task-artifacts/[artifactId]/versions/route.test.ts::test_duplicate_submit_deduplicated_by_operation`：同一 `operationId` 与同一六元组载荷连发两次（第二次即使最新版已推进），断言第二次 `200` 且 `deduplicated=true`、版本与完整哈希等于第一次结果、假存储版本数只增加一次。
  - AC-2.3：`enterprise/apps/web-portal/src/app/api/chat/task-artifacts/[artifactId]/versions/route.test.ts::test_same_operation_different_payload_rejected`：首发成功后同 `operationId` 改 `newText` 再发，断言 `40902` 且假存储版本数不变、既有操作记录指纹未被覆盖。
- **FR-3 版本冲突原子拒绝并保留草稿**：WHEN 保存时基版（`baseVersion` 或 `baseSha256` 任一）不是最新版且该 `operationId` 无已创建记录（陈旧基版与并发编辑的另一操作共用此路），THEN 整单拒绝、不生成新版本、不写操作记录、最新版字节不变，前端保留草稿并明示最新版信息。
  - AC-3.1：`enterprise/apps/web-portal/src/app/api/chat/task-artifacts/[artifactId]/versions/route.test.ts::test_stale_base_version_rejected_without_write`：假存储已由另一操作追加新版后以旧基线与新 `operationId` 保存，断言 `40901` 带现行 `currentVersion/currentSha256`、假存储版本数未增加、最新版字节等于冲突前字节、该 `operationId` 无操作记录。
  - AC-3.2：`enterprise/features/chat/src/task-artifacts/TaskArtifactDocxEditor.test.tsx::test_conflict_keeps_draft_and_shows_latest`：界面桩返回 `40901`，断言文本框草稿原样、显示最新版本号、未出现已保存字样、自动重试次数为零。
- **FR-4 简单正文白名单与保真拒绝**：WHEN 目标段落不满足 5.1 白名单任一条（多 run、多样式混排、超链接、公式、域、书签、文本框、表格内段、修订与批注特征、包级拒绝特征），THEN 枚举为不可编辑、保存被拒（`42201`）、不产生新版本、不连带修改任何非目标结构；白名单段保存后非目标段落、样式与其他包条目的解压字节与 `document.xml` 非目标树逐项不变。
  - AC-4.1：`enterprise/apps/web-portal/src/lib/task-artifacts/docx-paragraphs.test.ts::test_fidelity_rejection_list`：粗斜混排双 run 段、超链接段、公式段、域段、带书签段、文本框内段、表格内段、空段、含批注包、含修订文档、DOCTYPE 文档共十一类合成样本逐项断言 `editable=false` 且 `applyDocxParagraphEdit` 抛拒绝错误、无输出字节。
  - AC-4.2：`enterprise/apps/web-portal/src/lib/task-artifacts/docx-paragraphs.test.ts::test_simple_paragraph_edit_preserves_everything_else`：ED-018 形态合成样本（含 `add_paragraph` 式单 run 段两段与一段带首尾空白新文本的编辑目标）改后重读断言——目标段文本等于新文本且带首尾空白时其 `w:t` 的 `xml:space="preserve"` 在位、其余段文本不变、除 `word/document.xml` 外条目解压字节逐字节全等、`document.xml` 剔除目标 `w:t` 文本与 `xml:space` 属性后的树全等；另以主命名空间换绑前缀的样本断言识别一致、以同名元素错绑他种命名空间的样本断言按白名单外拒绝。
- **FR-5 失败不误报成功与断网未确认**：WHEN 读取、改字节、追加新版任一步在响应返回前失败，THEN 界面不显示已保存：确定性失败（42201、40901、存储抛错回执）停留在草稿保留的失败或冲突态；提交后断网等结果不可知情形停留在未确认态，保留草稿与 `operationId` 并以操作查询收敛（服务端可能已写入，界面不承诺零写入）。
  - AC-5.1：`enterprise/features/chat/src/task-artifacts/TaskArtifactDocxEditor.test.tsx::test_failure_never_shows_saved`：桩返回 500 与确定性错误码，断言草稿保留、无已保存标记、保存按钮恢复可点；同文件 `test_malformed_success_payload_not_saved` 断言新建响应版本号未加一或完整哈希格式非法时不进入已保存态而进入未确认态。
  - AC-5.2：`enterprise/apps/web-portal/src/app/api/chat/task-artifacts/[artifactId]/versions/route.test.ts::test_append_failure_writes_nothing`：假存储追加接口抛错，断言响应非 `201` 且假存储版本数未增加、操作记录无新增。
  - AC-5.3：`enterprise/features/chat/src/task-artifacts/TaskArtifactDocxEditor.test.tsx::test_disconnect_after_submit_queries_to_confirm`：保存桩在请求发出后抛网络错误，断言进入未确认态且草稿与 `operationId` 不变、无已保存字样；查询桩返回已创建时断言收敛为已保存且基线更新，查询桩返回未记录时断言恢复可编辑且以同一 `operationId` 重发不生成新标识。
- **FR-6 刷新、重开与下载一致性**：WHEN 保存成功，THEN 刷新页面重开同一 `artifactId` 读到新版段落文本，按新版与旧版分别下载的字节复算完整哈希分别等于两版登记值。
  - AC-6.1：`enterprise/features/chat/src/task-artifacts/TaskArtifactDocxEditor.test.tsx::test_reopen_after_save_reads_latest`：保存桩返回新版登记后重新拉取断言基线更新且段落为新文本；真实下载三方哈希核对按 5.5 第 2–3 步在 C-01 记录中留证，假存储测试只作界面层前提、不单独标分项通过。
- **FR-7 归属与路径隔离**：WHEN 请求未登录、访问他人租户或用户产物、或请求体含白名单外字段与路径值，THEN 分别返回 `40101`、`40401` 或 `40001`，不泄露目标是否存在。
  - AC-7.1：`enterprise/apps/web-portal/src/app/api/chat/task-artifacts/[artifactId]/versions/route.test.ts::test_isolation_and_payload_whitelist`：无会话断言 `40101`；假存储对他人 `artifactId` 返回空断言 `40401` 且错误信息不含存在性区分；请求体加 `path` 字段与 63 位截断哈希各断言 `40001` 且假存储无写入。
  - AC-7.2：`enterprise/features/chat/src/task-artifacts/TaskArtifactDocxEditor.test.tsx::test_readonly_share_view_has_no_edit_entry`：以 `readOnly=true` 渲染断言无文本框与保存按钮、段落只读可见；受授人上下文调用同一保存路由由 AC-7.1 的非本人 `40401` 覆盖，钉子旧版本不因本项新版本改变（现场步骤见 5.5 第 8 步，分享面本身归 ED-021）。
- **NFR-1 零新增依赖与零存储自建**：本项不新增 npm 依赖、不新建数据库表与存储目录，归档存储只经 082 接缝调用。
  - AC-NFR1.1：以 `git diff --name-only` 核对变更全部落在第 9 节白名单内，且 `enterprise/apps/web-portal/package.json` 与 `enterprise/features/chat/package.json` 不在变更列表。
- **NFR-2 个人文件本机隔离**：接口不接受本机路径、不读取服务器文件系统中的任务工作区文件，字节唯一来源是 082 按 `artifactId` 返回的归档字节。
  - AC-NFR2.1：以 `rg -n "readFile|createReadStream" enterprise/apps/web-portal/src/app/api/chat/task-artifacts enterprise/apps/web-portal/src/lib/task-artifacts` 核对本项新文件无文件系统读取调用（允许 `node:crypto` 与 JSZip 内存操作），同命令退出码非零（无命中）为通过。

## 7. 测试命令

实施时在 05-capabilities 工作树根目录执行；假存储单测不依赖真实归档与数据库，真实联验按 5.5 另行取证。依赖未安装或 082 接口未冻结时命令如实失败，不以缺席冒充通过。

```bash
pnpm --filter @agenticx/app-web-portal exec vitest run src/lib/task-artifacts/docx-paragraphs.test.ts src/app/api/chat/task-artifacts/[artifactId]/route.test.ts src/app/api/chat/task-artifacts/[artifactId]/versions/route.test.ts
pnpm --filter @agenticx/feature-chat exec vitest run src/task-artifacts/TaskArtifactDocxEditor.test.tsx src/i18n/chat-copy.test.ts
```

### 7.1 完成判定

- 判定命令：`test -s ".rdflow/local/enterprise-delivery/ED-020/$(git rev-parse HEAD)/result.json" && grep -q '"status": "passed"' ".rdflow/local/enterprise-delivery/ED-020/$(git rev-parse HEAD)/result.json" && cd enterprise && pnpm --filter @agenticx/app-web-portal exec vitest run src/lib/task-artifacts/docx-paragraphs.test.ts src/app/api/chat/task-artifacts/[artifactId]/versions/route.test.ts && pnpm --filter @agenticx/feature-chat exec vitest run src/task-artifacts/TaskArtifactDocxEditor.test.tsx`

说明：退出码为 0 只证明 C-01 记录在位且本项测试全绿；整条 `passed` 还须 082 接口已冻结、5.5 三方哈希与冲突、保真两项现场取证齐全且独立验收人实际核对，缺任一项上限 `blocked`。本轮只修订计划、未实施，执行判定命令必然失败，属预期行为。

## 8. 回滚方式

本轮只动本计划文件，删除或回退本计划文件即回滚，无产品改动、无数据变更。实施阶段的回退为删除第 9 节白名单内的新建文件并还原 `index.ts`、`chat-copy.ts`、`MachiChatView.tsx` 的追加行；本项不触任何迁移与存储数据，已生成的归档版本（含保存产生的新版本）按 082 既有留存策略保留，回退不删版本。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符，均为 05-capabilities 工作树根目录下的路径：

```text
enterprise/apps/web-portal/src/lib/task-artifacts/docx-paragraphs.ts
enterprise/apps/web-portal/src/lib/task-artifacts/docx-paragraphs.test.ts
enterprise/apps/web-portal/src/app/api/chat/task-artifacts/[artifactId]/route.ts
enterprise/apps/web-portal/src/app/api/chat/task-artifacts/[artifactId]/route.test.ts
enterprise/apps/web-portal/src/app/api/chat/task-artifacts/[artifactId]/versions/route.ts
enterprise/apps/web-portal/src/app/api/chat/task-artifacts/[artifactId]/versions/route.test.ts
enterprise/features/chat/src/task-artifacts/task-artifact-client.ts
enterprise/features/chat/src/task-artifacts/TaskArtifactDocxEditor.tsx
enterprise/features/chat/src/task-artifacts/TaskArtifactDocxEditor.test.tsx
enterprise/features/chat/src/index.ts
enterprise/features/chat/src/i18n/chat-copy.ts
enterprise/apps/web-portal/src/components/MachiChatView.tsx
```

- 不得碰的文件或函数：深研文本链的全部生产代码（`artifact-store.ts`、`DeepResearchFilesPanel.tsx`、`assistant-content.ts` 的展示变换语义）、附件原件存储 `original-store.ts` 与附件解析 `attachment-parse.ts`（只读参照）、`enterprise/packages/db-schema/` 与任何迁移、桌面与托管运行时代码、ED-018 生成工具与 ED-019 核验逻辑、07 树中除本计划外的任何文件与 `.rdflow` 台账（C-01 记录按总规划在实施取证时另行落盘，不属本节改码范围）。
- 重大变化待裁决（未冻结前不实施）：082 路由与存储方法名、操作查询面形态、响应头名与错误码值落点、归档保留与下载计量、改字节执行方替换门槛——保真白名单、文本约束与幂等语义已按第 10 节 D 项定死、不在裁决范围；裁决落地前禁止以新端点、新表、新依赖绕过 082 边界自建归档。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 已决保守默认与仍未决项（未决部分列出不实施）

下列 D 项已按保守工程默认在本计划内定死，不再作为实施前置问题；U 项未冻结前对应部分不得实施、不得在界面或接口上宣称已冻结：

- D-1 段落定位已决：`paragraphIndex`（正文直属段序号）加 `paragraphTextSha256`（原文完整摘要），不使用 `w14:paraId` 等文档内标识——序号只在同一版字节内有意义，跨版保存后对新版重新枚举，基版哈希校验保证序号不漂移。定位字段的内外同名映射见第 4.1 节。
- D-2 保真范围已决：只枚举正文直属段落，只放行 5.1 简单正文白名单；页眉、页脚、文本框、脚注、尾注、表格内段落首期不枚举；公式（`m:oMath`）、域、书签、超链接等一切复杂结构默认拒绝。扩大范围须另行修订本节并补样本，不得在实施中放宽。
- D-3 请求形态与上限已决：JSON 请求体（浏览器不上传改后字节，服务端改字节后交 082 追加）；`newText` 上限一万字符、单文件字节上限沿用 082 归档上限，超限 `40001`。
- D-4 文本约束已决：`newText` 去首尾空白后必须非空，含换行、制表符或控制字符即 `40001`；首尾空格允许且走 `xml:space="preserve"`（5.1），段中空白原样。
- D-5 草稿与操作标识已决：草稿与 `operationId` 只存组件内存，刷新即弃，不落任何浏览器存储；结果未确认态只靠内存标识加操作查询收敛，刷新后无法确认的在途操作按未记录处理、安全门槛是重新载入最新版核对后再保存。
- D-6 改字节执行方已决：用既有 `jszip` 加 `@xmldom/xmldom` 就地改目标段唯一 `w:t`，不引入任何新依赖；异步签名以 5.1 为准。
- D-7 幂等与断网已决：同操作同指纹去重返回既有结果、同操作不同指纹 `40902`、陈旧基版与并发后到者 `40901`、拒绝不记操作记录；提交后断网不承诺零写入，以操作查询确认收敛（第 4.1、5.2、5.3 节）。
- U-1 与 082 的冻结界面：082 的具体路由名、存储方法名、操作查询面形态、下载响应头名，以及 `40901/40902/42201` 码值与 `currentVersion/currentSha256` 在 082 回执中的确切落点，须与 082 冻结稿对齐后回填本计划第 4.1、5.2、5.4 节；字段名与五种情形语义按 D-7 已定死，082 只能改名路由与方法、不得改语义。
- U-2 归档侧保留与下载计量：旧版保留时长、删除入口、下载次数审计全部归 082，本项只消费列表与下载能力；082 冻结前界面不得承诺保留期限。
- U-3 执行方替换门槛：若实施时 AC-4.2 的合成样本或 ED-018 真实产物证明 `@xmldom/xmldom` 序列化破坏非目标树（自检对照未过），必须停工并另立依赖裁决修订本计划，禁止在实施中直接引入替代库或放宽白名单。
