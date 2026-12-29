# EDD 单条标注卡

把这一页复制到工单、评审记录或内部表单中，一页只记录一个 `(repo, PR)` 对象。先抄事实，再做判断。没有证据的字段写 `unknown` 或留空，并在备注中说明缺口。

## 0. 标注状态

- `record_id`：
- `batch_id`：
- `review_status`：`unreviewed` / `reviewed` / `adjudicated`
- `annotator`：
- `reviewed_by`：

## 1. 来源与时间

- `repo`：
- `pr`：
- `first_merge_commit`：
- `task_type`：
- `event_at`：
- `recorded_at`：
- `source_refs`：

## 2. 交付与验收

- `dedupe_status`：`unique` / `duplicate`
- `duplicate_of`：
- `acceptance_status`：`pass` / `fail` / `pending`
- `acceptance_evidence`：
- `acceptance_evidence_url`：
- `evidence_level`：`A` / `B` / `C` / `D`
- `evidence_refs`：

判定提示：合并记录不等于人工验收。没有验收凭证时使用 `pending`，不要把该行计入已确认 EDD。

## 3. 标准工作量

- `complexity`：`simple` / `complex` / `high` / `unclassified`
- `standard_version`：
- `standard_hours`：
- `edd`：`standard_hours / 8`
- `档位依据`：

实际耗时不会自动改变档位。复杂度无法从判定卡确认时填 `unclassified`，不要用成本或个人努力猜档位。

## 4. 资格线

- `pmf_version`：
- `pmf_status`：`pass` / `fail` / `unknown`
- `必需指标与原值`：
- `pmf_missing_reason`：

资格结论和 EDD 数量分开保存。一个必需指标超阈值就是 `fail`，缺一项必需指标就是 `unknown`。

## 5. 实际投入与缺陷

- `observed_hours`：
- `retry_count`：
- `rework_hours`：
- `human_cost_cny`：
- `model_cost_cny`：
- `other_cost_cny`：
- `defect_status`：`none` / `found` / `unknown`
- `defect_observed_at`：
- `adjustment_edd`：
- `原始记录引用`：

缺失不能填 0。冲减只在归因确认后填写，且不能超过原记录的 EDD。风险预测不写成实际冲减。

## 6. 复核结论

- `confidence`：`high` / `medium` / `low`
- `notes`：
- `是否进入候选校准集`：`yes` / `no`
- `排除或待补原因`：

复核员只裁决事实和口径，不评价个人贡献，也不把 EDD 接入绩效、薪酬、排名或生产准入。

## 快速复核清单

- [ ] `(repo, PR)` 唯一，重复项已引用原记录
- [ ] `event_at` 与 `recorded_at` 分开，时区明确
- [ ] 验收证据可回看，证据等级与备注一致
- [ ] 档位来自冻结判定卡，`edd = standard_hours / 8`
- [ ] 资格原值、单位、窗口和缺失原因保留
- [ ] 失败尝试、复核和返工没有从成本中漏掉
- [ ] 缺陷归因、冲减比例和原始记录可追溯
- [ ] 没有用个人比率或 EDD 余额做组织决策

相关规则见[人工标注指南](annotation-guide.md)和[经济学与数学模型](economic-model.md)。
