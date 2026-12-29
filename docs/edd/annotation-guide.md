# EDD 真实组织数据人工标注指南

本指南把 [ADR-0005](ADR-0005-单位性质与三条线.md) 和 [经济学与数学模型](economic-model.md) 改写成可执行的人工标注流程。它服务于校准、复核和研究报表，不直接修改账本，也不用于绩效、薪酬、排名或生产准入。

> **先记住一条**　标注员记录“看到了什么、依据是什么、还缺什么”。标注员不替数据编造事实，不用成本、价格或个人努力去推导资格，也不因为不确定而填零。

## 1. 每条记录的最小结构

建议使用 CSV、表格或表单保存一行一条“独立验收对象”。同一对象的补充证据可以追加到证据表，通过 `record_id` 关联。

| 字段 | 必填 | 填写方式 | 示例 |
| --- | --- | --- | --- |
| `record_id` | 是 | 稳定 ID，不能复用 | `EDD-2026Q4-0042` |
| `source_type` | 是 | `repo_pr`、`ticket`、`contract`、`time_log`、`transaction`、`other` | `repo_pr` |
| `source_id` | 是 | 来源系统中的 ID 或脱敏引用 | `repoA#381` |
| `scope_id` | 是 | 本次验收范围或批次 ID | `checkout-v2` |
| `team_id` | 是 | 团队或空间归属，不能填个人代号 | `payments` |
| `person_participation` | 否 | 仅记录是否参与验收产出，不计算个人比率 | `yes`、`no`、`unknown` |
| `event_at` | 是 | 事情实际发生或合并的时间，带时区 | `2026-10-18T09:30:00+08:00` |
| `recorded_at` | 是 | 本次登记时间，带时区 | `2026-10-21T14:10:00+08:00` |
| `class_k` | 条件必填 | `simple`、`complex`、`high` 或冻结表中的类别 | `complex` |
| `standard_version` | 条件必填 | 当时有效的标准工时表版本 | `v1` |
| `edd_amount` | 条件必填 | 按冻结表计算，禁止凭感觉改写 | `1.5` |
| `acceptance_label` | 是 | `accepted`、`rejected`、`pending`、`not_applicable` | `accepted` |
| `qualification_label` | 否 | `pass`、`fail`、`undecidable`、`not_tested` | `undecidable` |
| `cost_human_hours` | 否 | 全批人时，含失败、复核、返工；不填 0 代替缺失 | `18.5` |
| `cost_cash` | 否 | 与该范围匹配的现金成本，注明币种与口径 | `CNY 920` |
| `defect_label` | 否 | `none_observed`、`confirmed`、`disputed`、`unknown` | `confirmed` |
| `adjustment_edd` | 否 | 已确认冲减或冲回，保留正负方向与引用 ID | `-0.6` |
| `evidence_level` | 是 | `A`、`B`、`C`、`D` | `B` |
| `evidence_refs` | 是 | 证据链接、文件哈希或受控位置 | `pr://repoA/381;test://run77` |
| `annotator_id` | 是 | 标注员代号，不向报表公开个人表现 | `ann-07` |
| `review_status` | 是 | `unreviewed`、`second_pass`、`adjudicated`、`frozen` | `second_pass` |
| `notes` | 否 | 只写可观察事实、缺口和裁决依据 | `验收截图缺少时间戳` |

金额、工时、交易价格和资格原值分栏保存。不要把 `edd_amount` 与元直接相乘，也不要用 `cost_cash` 推回 EDD。

## 2. 先标对象，再标事实

每次标注按下列顺序完成。顺序能减少“先看到一个好看的结论，再倒推证据”的确认偏差。

1. **建立对象**　确认 `record_id`、来源、范围、团队、时间和去重状态。
2. **核对交付**　确认对象是否已合并、验收范围是否清楚、是否存在拆分或重复。
3. **确定档位**　只依据冻结的类别定义和标准工时表。无法判定时用 `class_k=unknown`，不要猜。
4. **记录资格**　逐项抄录 PMF 原值、单位、窗口和阈值，再给出 `pass`、`fail` 或 `undecidable`。
5. **记录投入与风险**　把人时、现金成本、失败尝试和缺陷证据分开填写。
6. **附证据并标等级**　每个关键判断至少有一条可回看证据。证据不够就降低等级并写缺口。
7. **提交复核**　完成自检后交给第二位标注员或核心维护者，不在同一行里悄悄改动历史判断。

## 3. 事实标签和允许的含义

### 3.1 交付和验收

| 标签 | 何时使用 | 不允许的解释 |
| --- | --- | --- |
| `accepted` | 合并记录和人工验收证据均存在，范围可对应 | 不能据此证明质量永久有效 |
| `rejected` | 明确验收失败或撤销 | 不能改写成“零工作量” |
| `pending` | 仍在等待验收或证据补齐 | 不能先记入已验收总量 |
| `duplicate` | 同一 `(repo, PR)` 或同一受控来源重复到达 | 不能把重复行相加 |
| `split_scope` | 一个实际范围拆成多个记录，独立性尚未确认 | 不能自动合并或自动叠加 |
| `cross_team` | 多团队共同交付 | 先记录共建关系，再按裁决分配或单列 |

`duplicate`、`split_scope` 和 `cross_team` 是数据关系标签。它们不等于失败，也不改变原始证据。

### 3.2 资格

资格只针对给定用途、指标代次和时间窗口。对每项必需指标记录 `observed`、`missing` 或 `out_of_range`，然后按以下规则汇总。

| 条件 | 汇总标签 |
| --- | --- |
| 有一项必需指标超出范围 | `fail` |
| 所有必需指标齐全且在范围内 | `pass` |
| 仍缺任一必需指标，或窗口不一致 | `undecidable` |
| 尚未开始检查 | `not_tested` |

资格标签与 EDD 数量独立。多记 EDD 不能把 `fail` 改成 `pass`，成本更低也不能补齐缺失指标。

### 3.3 缺陷和调整

| 标签 | 使用要求 |
| --- | --- |
| `none_observed` | 只表示在已完成观察窗口内没有发现，不表示未来零风险 |
| `confirmed` | 有归因记录、责任比例和确认时间 |
| `disputed` | 存在争议，尚未形成可执行的归因结论 |
| `unknown` | 无法判断或随访不足 |

冲减只在责任被确认后登记。冲减记录必须引用原始 `record_id`，累计净冲减不能超过该对象的原额。撤销原判断时记录冲回事件，不能覆盖原行。

## 4. 证据等级

证据等级描述“判断可复核的程度”，不是给人或团队评分。等级应按关键字段分别记录，若表格只有一个等级，取最弱的关键证据等级。

| 等级 | 定义 | 可支持的结论 | 常见例子 |
| --- | --- | --- | --- |
| `A` | 一手系统记录可定位，时间、范围和结果能独立复核 | 可用于冻结样本和统计估计 | 合并事件、验收凭证、结算流水、带哈希的测试产物 |
| `B` | 两个相互独立的来源相互印证，存在小的人工整理 | 可用于候选样本，需抽查 | PR + 验收表，工时日志 + 账单 |
| `C` | 单一人工记录或可追溯但无法独立验证的材料 | 只能用于探索性分析 | 负责人回填、会议纪要、无时间戳截图 |
| `D` | 推测、口述、无法定位的摘要或缺失关键字段 | 只能登记缺口，不能入统计分母 | “大约完成”“应该是复杂任务” |

`D` 不是零值。对 `D` 级记录保留原文和缺失原因，状态设为 `pending` 或 `undecidable`。

## 5. 档位判定卡

每个标准版本应配一张一页式判定卡。标注员只从卡片中选择，不直接修改模型公式。

```text
标准版本：v1       生效时间：____       维护人：____

类别 simple
- 必须满足：单模块范围、边界测试、单元测试、文档更新
- 排除：跨模块接口、数据迁移、架构调整
- 标准小时：8       EDD/件：1

类别 complex
- 必须满足：跨模块变更或集成测试，范围仍可在一次验收中闭合
- 排除：大范围迁移、基础架构重构
- 标准小时：12      EDD/件：1.5

类别 high
- 必须满足：架构变更、迁移或大范围重构至少一项
- 标准小时：20      EDD/件：2.5

不能判断时：class_k=unknown，记录触发冲突的证据，不在备注里私自选一档。
```

实际使用时，把上述示例替换为已经冻结的任务定义。一个任务不能因为实际耗时长就自动升档，也不能因为 Agent 加速就自动降档。标准工时和实际投入分别记录。

## 6. 人工复核卡

第二位复核员逐条勾选以下项目。复核只处理事实和口径，不追问个人“贡献值”。

```text
[ ] record_id/source_id 唯一且可回看
[ ] event_at 与 recorded_at 分开，时区明确
[ ] scope_id 能说明本条记录的验收边界
[ ] 合并、验收、档位判断各有证据或明确缺口
[ ] 同一 repo/PR 没有重复入账
[ ] split_scope/cross_team 关系已标出
[ ] EDD 由标准版本表计算，未与成本或价格换算
[ ] 资格逐项保留原值、单位、窗口和阈值
[ ] 人时包含失败、复核和返工，缺失没有填零
[ ] 缺陷冲减有责任比例、时间和原记录引用
[ ] 证据等级与 notes 一致
[ ] 结论没有用于绩效、薪酬、排名或生产门禁
```

若两位标注员意见不同，先把分歧编码为 `adjudication_needed`，保留两份判断和证据引用。核心维护者只裁决口径，不替缺失证据补事实。裁决后在 `decision_log` 写明规则、日期、适用版本和是否回溯历史记录。

## 7. 边界案例速查

| 情况 | 应该怎么标 | 备注 |
| --- | --- | --- |
| PR 已合并但没有人工验收证据 | `acceptance_label=pending`，EDD 暂不入账 | 不能把合并等同于验收 |
| 同一 PR 被再次提交，档位不同 | 标记 `duplicate`，保留首次有效记录并记录冲突 | 不取平均，不叠加 |
| 一个功能拆成两张 PR | 两条原始记录加 `split_scope` | 等确认独立验收后再比较总量 |
| 多团队共同完成一个 PR | 一条交付记录，加 `cross_team` 关系 | 不能各团队复制全额 EDD |
| 只有“复杂”口头描述 | `class_k=unknown`，证据等级 `D` | 等判定卡所需证据 |
| 实际只用了 2 小时完成 high | 仍按冻结档位记标准 EDD，另记实际人时 | 加速改变成本，不改变标准工作量 |
| 资格缺少一个必需指标 | `qualification_label=undecidable` | 不用 EDD 或成本填补缺失 |
| 当前窗口没有发现缺陷 | `none_observed` | 不能标成“未来风险为零” |
| 交易金额包含多个不可拆分交付 | 价格样本排除或单独标 `bundle_unallocable` | 不把总额除以猜测的 EDD |
| 记录只存在于个人回忆 | `evidence_level=D` | 可作为找线索的待办，不进入统计分母 |

## 8. 建议的标注工作簿

使用四张表，能让事实、证据和裁决互相分开。

1. **`records`**　保存上面第 1 节的一行一条对象。
2. **`evidence`**　保存 `record_id`、证据类型、来源位置、采集时间、哈希、可见范围和证据等级。
3. **`qualification_checks`**　保存 `record_id`、指标代次、指标名、原值、单位、窗口、阈值、`pass/fail/missing` 和检查人。
4. **`decisions`**　保存争议 ID、两份候选判断、裁决规则、裁决人、日期、生效版本和是否回溯。

推荐把原始导出设为只读。任何清洗、合并、冲减和排除都生成新的 `transformation_id`，并在发布报表时附上记录数变化。

### 8.1 当前仓库的 R25 CSV 适配表

可直接复制[空白模板](annotation-template.csv)，或先看[带样例的模板](annotation-template.example.csv)。它把 `repo` 与 `pr` 拆成独立列，方便和当前工作台的 `(repo, PR)` 去重键核对。通用工作簿字段与 R25 列的对应关系如下。

| 指南字段 | R25 CSV 列 | 说明 |
| --- | --- | --- |
| `source_id` | `repo` + `pr` | 组合成 `repo#pr`，不要用记录 ID 代替来源 ID |
| `class_k` | `complexity` | `simple`、`complex`、`high`，无法判定时填 `unclassified` |
| `standard_version` | `notes` | 当前 R25 只实现 v1 档位，版本信息写入备注并在批次中固定 |
| `edd_amount` | `edd` | 由标准小时除以 8 计算，不能按成本回填 |
| `acceptance_label` | `acceptance_status` | `accepted` 对应 `pass`，`rejected` 对应 `fail`，`pending` 保持 `pending` |
| `annotator_id` | `annotator` | 只用于追踪标注和复核，不发布个人表现 |
| `evidence_level` | `evidence_level` | `A`、`B`、`C`、`D`，按第 4 节判定 |
| `evidence_refs` | `evidence_refs` | 证据链接、文件哈希或受控文件位置，多个值用分号分隔 |
| `acceptance_evidence_url` | `acceptance_evidence_url` | 无链接时把受控文件位置写入 `acceptance_evidence` |
| `review_status` | `review_status` | `unreviewed`、`reviewed`、`adjudicated`，其中 `reviewed` 表示已完成第二次复核 |

模板中的工时、成本、缺陷、PMF 和复核列保留原始量与缺口。`defect_status=found` 表示已有缺陷记录，等价于通用字段中的 `confirmed`，但仍需在备注和后续调整表中填写归因。空白表示“尚未观测”，不能改填为 0。运行 `node docs/edd/validate-annotations.mjs docs/edd/annotation-template.example.csv` 可以在提交前发现格式问题。

## 9. 标注批次的发布门槛

一个批次可以进入探索性分析、校准候选集或冻结统计集。发布状态按下表判断。

| 状态 | 最低要求 | 可做什么 |
| --- | --- | --- |
| `exploratory` | 记录有来源，缺口已标出 | 看分布、发现定义问题 |
| `calibration_candidate` | 关键字段至少 B 级，范围和版本一致，边界样本已抽查 | 估计档位、缺陷或成本参数 |
| `frozen` | 双人复核完成，争议已裁决，规则和截止时间已登记 | 生成正式版本报告 |

冻结后发现新证据时，不覆盖旧批次。建立新版本并说明新增、删除、改判的记录数。任何校准报告都应同时披露样本量、缺失、排除、证据等级分布和无法识别的假设。

## 10. 自动化边界

Agent 可以自动完成导出、字段补全、去重候选、时间转换、公式计算、缺失统计、抽样清单和报告草稿。它可以把“证据不足”“时间冲突”“拆分风险”排到队列里。

Agent 不能独立决定任务边界、资格阈值、标准工时版本、跨团队归属或争议裁决。真实组织数据的首个版本应由人先冻结标注协议，Agent 再执行重复工作，人对边界样本、抽样质量和最终发布负责。

## 11. 一行示例

```csv
record_id,source_type,source_id,scope_id,team_id,event_at,recorded_at,class_k,standard_version,edd_amount,acceptance_label,qualification_label,cost_human_hours,defect_label,evidence_level,review_status,notes
EDD-2026Q4-0042,repo_pr,repoA#381,checkout-v2,payments,2026-10-18T09:30:00+08:00,2026-10-21T14:10:00+08:00,complex,v1,1.5,accepted,undecidable,18.5,none_observed,B,second_pass,PMF 缺少延迟指标，待补测；PR 与验收截图已交叉核对
```

这行可以进入候选校准集，但不能据此发布“资格通过”或“未来没有缺陷”。

## 12. 版本和引用

- 单位性质、三条线、个体层限制和对外价格规则以 [ADR-0005](ADR-0005-单位性质与三条线.md) 为准。
- 公式、标准工时、风险和价格统计的假设见 [经济学与数学模型](economic-model.md)。
- 当前工作台 R25 的手动登记不能自动证明合并时间或人工验收状态。因此本指南的 `accepted`、`event_at` 和证据等级需要人工核对，不能从 R25 看板直接推断。
