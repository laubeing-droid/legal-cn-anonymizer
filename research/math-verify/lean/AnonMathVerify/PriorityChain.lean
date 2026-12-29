/-!
# PriorityChain — T3：三级优先链单向性引理形式化与证明

对齐 `20261126_三家等价拼装施工单-v4.1.md` §0.5 站 3（合并仲裁）：
- ① 字段宇宙确定性命中（正则/词典，置信 1.0）→ 覆盖学生犹豫；结构化字段规则永远赢、语义字段模型赢
- ② 模型笃定（高置信单类）→ 按模型定
- ③ 仍犹豫 → 轻档先遮再发 + 回执标注来源（规则覆盖 / 模型确认 / 默认遮 三档，诚实回执）
- 铁律：**宇宙单向覆盖——「字段宇宙未命中 ≠ 不存在」，不得否决模型笃定**

本文件在 `leanprover/lean4:v4.30.0` 下零外部依赖、零 `sorry` 编译通过。
-/

namespace LegalAnonymizer.Spec.PriorityChain

/-- 字段域划分：结构化确定性字段 vs 开放语义字段（PER/ORG/address）。 -/
inductive FieldDomain where
  | structured  -- 身份证号/手机号/银行卡/统一社会信用代码/车牌/邮箱/案号/金额/日期等
  | semantic    -- 自然人姓名/机构名/住址等（NER 主场）
deriving DecidableEq, Repr

/-- 字段标签（携带其所属域）。 -/
structure FieldTag where
  code   : String
  domain : FieldDomain
deriving DecidableEq, Repr

/-- 站 3 第一级输入：字段宇宙（正则/确定性词典）信号。 -/
inductive UniverseSignal where
  | hit  (tag : FieldTag)   -- 确定性命中（置信 1.0）
  | miss                    -- 宇宙未命中（≠ 不存在！）
deriving DecidableEq, Repr

/-- 站 3 第二级输入：NER 模型信号（单类高置信 vs 犹豫/中熵 vs 明确负例）。 -/
inductive ModelSignal where
  | confident (tag : FieldTag) -- 高置信单类（笃定）
  | hesitant                   -- 中熵/边界犹豫（需由宇宙覆盖或默认遮兜底）
  | negative                   -- 高置信非实体（O 类）
deriving DecidableEq, Repr

/-- 档位：轻档先遮再发 vs 严格审校挂起。 -/
inductive ArbiterMode where
  | lightweightOutbound
  | strictReview
deriving DecidableEq, Repr

/-- 回执诚实来源标注三档（+ 未触发占位）。 -/
inductive ReceiptProvenance where
  | ruleOverride    -- 规则覆盖（字段宇宙确定性命中生效）
  | modelConfirmed  -- 模型确认（模型笃定生效）
  | defaultMasked   -- 默认遮（模型犹豫且宇宙未命中时的保守兜底）
  | notTriggered    -- 双方皆未触发（保留原文）
deriving DecidableEq, Repr

/-- 站 3 仲裁结果。 -/
inductive ArbiterDecision where
  | act           (tag : FieldTag) (prov : ReceiptProvenance) -- 按类别执行换/遮/不动
  | maskFirstSend (prov : ReceiptProvenance)                  -- 轻档：没把握先遮再发
  | holdForReview (prov : ReceiptProvenance)                  -- 严审档：挂起人工复核
  | keepUnchanged (prov : ReceiptProvenance)                  -- 原样保留
deriving DecidableEq, Repr

/-- 站 3 判定是否触发了保护动作（非 `keepUnchanged`）。 -/
def ArbiterDecision.isProtected : ArbiterDecision → Bool
  | .keepUnchanged _ => false
  | _                => true

/-- 读出仲裁结果的回执来源标注。 -/
def ArbiterDecision.provenance : ArbiterDecision → ReceiptProvenance
  | .act _ p           => p
  | .maskFirstSend p   => p
  | .holdForReview p   => p
  | .keepUnchanged p   => p

/-- 站 3 三级优先链可执行仲裁算子：
    1. 字段宇宙命中且为结构化字段 → 规则永远赢（`ruleOverride`）；
    2. 字段宇宙命中且为语义字段（如有限词表）→ 若模型对语义字段笃定则模型赢（`modelConfirmed`），
       否则规则覆盖模型犹豫/漏报（`ruleOverride`）；
    3. 字段宇宙未命中：
       - 若模型笃定 → 严禁否决，按模型定（`modelConfirmed`）；
       - 若模型犹豫 → 轻档先遮再发（`defaultMasked`），严审档挂起复核（`defaultMasked`）；
       - 若模型明确负例 → 原样保留（`notTriggered`）。 -/
def arbitrate (mode : ArbiterMode) (u : UniverseSignal) (m : ModelSignal) : ArbiterDecision :=
  match u with
  | .hit tu =>
    match tu.domain with
    | .structured => .act tu .ruleOverride
    | .semantic   =>
      match m with
      | .confident tm =>
        match tm.domain with
        | .semantic   => .act tm .modelConfirmed
        | .structured => .act tu .ruleOverride
      | .hesitant => .act tu .ruleOverride
      | .negative => .act tu .ruleOverride
  | .miss =>
    match m with
    | .confident tm => .act tm .modelConfirmed
    | .hesitant     =>
      match mode with
      | .lightweightOutbound => .maskFirstSend .defaultMasked
      | .strictReview        => .holdForReview .defaultMasked
    | .negative     => .keepUnchanged .notTriggered

/-! ### 核心引理 1：「字段宇宙未命中 ≠ 不存在」（逻辑反驳与存在性见证） -/

/-- 语义世界抽象：字段宇宙是声音性（命中即真敏感）但不完备（未命中仍可能存在真敏感）的半判定器。 -/
structure PartialUniverseModel (Span : Type) where
  isTrueSensitive : Span → Prop
  universeHit     : Span → Bool
  soundOnHit      : ∀ x, universeHit x = true → isTrueSensitive x
  incompleteWitness : ∃ x, isTrueSensitive x ∧ universeHit x = false

/-- **引理 T3-1（字段宇宙未命中 ≠ 不存在）**：
    只要存在至少一个未落在确定性正则/词表中的真实敏感提及（如未声明案外人名），
    蕴含式 `∀ x, universeHit x = false → ¬ isTrueSensitive x` 逻辑为假！ -/
theorem universe_miss_not_imply_absent {Span : Type} (M : PartialUniverseModel Span) :
    ¬ (∀ x, M.universeHit x = false → ¬ M.isTrueSensitive x) := by
  intro hclosed
  obtain ⟨x, hsens, hmiss⟩ := M.incompleteWitness
  exact hclosed x hmiss hsens

/-- 具体见证实例：在中文法律文书域（字符串片段）中，仅覆盖已知固定正则/词表的字段宇宙
    对未声明案外人姓名 `"陈晓东"` 返回 `false`，但其确实是真实敏感实体。 -/
def concreteLegalUniverse : PartialUniverseModel String where
  isTrueSensitive := fun s => s = "13800138000" ∨ s = "陈晓东"
  universeHit     := fun s => s == "13800138000"
  soundOnHit      := by
    intro x hx
    simp at hx
    exact Or.inl hx
  incompleteWitness := ⟨"陈晓东", Or.inr rfl, by decide⟩

theorem concrete_universe_miss_not_imply_absent :
    ¬ (∀ x, concreteLegalUniverse.universeHit x = false → ¬ concreteLegalUniverse.isTrueSensitive x) :=
  universe_miss_not_imply_absent concreteLegalUniverse

/-! ### 核心引理 2：宇宙单向覆盖——未命中绝不否决模型笃定 -/

/-- **引理 T3-2（宇宙未命中不得否决模型笃定）**：
    无论处于轻档还是严审档，当字段宇宙未命中且模型给出高置信单类 `tm` 时，
    仲裁必采信模型并标注 `modelConfirmed`，绝不会输出 `keepUnchanged` 或降级为 `defaultMasked`。 -/
theorem universe_miss_never_vetoes_confident_model (mode : ArbiterMode) (tm : FieldTag) :
    arbitrate mode .miss (.confident tm) = .act tm .modelConfirmed := rfl

/-- **引理 T3-3（单向覆盖单调性）**：
    将字段宇宙信号从 `miss` 强化为任意 `hit tu`，永不会把原本受保护的片段退化为 `keepUnchanged`。 -/
theorem one_way_override_preserves_protection (mode : ArbiterMode) (tu : FieldTag) (m : ModelSignal) :
    (arbitrate mode .miss m).isProtected = true →
    (arbitrate mode (.hit tu) m).isProtected = true := by
  intro _
  cases tu with
  | mk code dom =>
    cases dom with
    | structured => rfl
    | semantic =>
      cases m with
      | confident tm =>
        cases tm with
        | mk _ dm => cases dm <;> rfl
      | hesitant => rfl
      | negative => rfl

/-- 强单调性：只要字段宇宙命中，无论模型输出什么，结果必受保护（绝不 `keepUnchanged`）。 -/
theorem universe_hit_always_protects (mode : ArbiterMode) (tu : FieldTag) (m : ModelSignal) :
    (arbitrate mode (.hit tu) m).isProtected = true := by
  cases tu with
  | mk _ dom =>
    cases dom with
    | structured => rfl
    | semantic =>
      cases m with
      | confident tm =>
        cases tm with
        | mk _ dm => cases dm <;> rfl
      | hesitant => rfl
      | negative => rfl

/-! ### 核心引理 3：结构化规则必赢、语义字段模型赢、犹豫先遮与诚实回执 -/

/-- **引理 T3-4（结构化字段规则永远赢）**：
    只要字段宇宙命中结构化字段（如身份证/手机/银行卡/案号），无论模型是笃定他类、犹豫还是负例，
    一律按规则定并标注 `ruleOverride`。 -/
theorem structured_rule_always_wins (mode : ArbiterMode) (tu : FieldTag) (m : ModelSignal)
    (hstruct : tu.domain = .structured) :
    arbitrate mode (.hit tu) m = .act tu .ruleOverride := by
  cases tu with
  | mk code dom =>
    simp only at hstruct
    subst hstruct
    rfl

/-- **引理 T3-5（语义字段模型赢）**：
    当字段宇宙命中语义词表且模型对语义字段高置信笃定时，按模型分类定并标注 `modelConfirmed`。 -/
theorem semantic_model_wins_when_confident (mode : ArbiterMode) (tu tm : FieldTag)
    (hu_sem : tu.domain = .semantic) (hm_sem : tm.domain = .semantic) :
    arbitrate mode (.hit tu) (.confident tm) = .act tm .modelConfirmed := by
  cases tu with
  | mk cu du =>
    cases tm with
    | mk cm dm =>
      simp only at hu_sem hm_sem
      subst hu_sem; subst hm_sem
      rfl

/-- **引理 T3-6（宇宙确定性命中覆盖模型犹豫）**：
    模型犹豫时，只要字段宇宙命中（不论结构化还是语义词典），即由规则确定性覆盖，不落入默认遮。 -/
theorem universe_hit_overrides_hesitant (mode : ArbiterMode) (tu : FieldTag) :
    arbitrate mode (.hit tu) .hesitant = .act tu .ruleOverride := by
  cases tu with
  | mk _ dom => cases dom <;> rfl

/-- **引理 T3-7（轻档仍犹豫先遮再发 + 诚实标注 `defaultMasked`）**。 -/
theorem hesitant_lightweight_masks_default :
    arbitrate .lightweightOutbound .miss .hesitant = .maskFirstSend .defaultMasked := rfl

/-- **引理 T3-8（诚实回执三档溯源定理）**：
    回执来源标签与真实决策路径一一对应，杜绝虚报来源：
    - `ruleOverride` 仅可由 `u = .hit _` 产生；
    - `modelConfirmed` 仅可由 `m = .confident _` 产生；
    - `defaultMasked` 仅可由 `u = .miss ∧ m = .hesitant` 产生；
    - `notTriggered` 仅可由 `u = .miss ∧ m = .negative` 产生。 -/
theorem receipt_provenance_honest (mode : ArbiterMode) (u : UniverseSignal) (m : ModelSignal) :
    ((arbitrate mode u m).provenance = .ruleOverride → ∃ tu, u = .hit tu) ∧
    ((arbitrate mode u m).provenance = .modelConfirmed → ∃ tm, m = .confident tm) ∧
    ((arbitrate mode u m).provenance = .defaultMasked → u = .miss ∧ m = .hesitant) ∧
    ((arbitrate mode u m).provenance = .notTriggered → u = .miss ∧ m = .negative) := by
  cases u with
  | hit tu =>
    cases tu with
    | mk cu du =>
      cases du with
      | structured =>
        refine ⟨fun _ => ⟨⟨cu, .structured⟩, rfl⟩, ?_, ?_, ?_⟩ <;> simp [arbitrate, ArbiterDecision.provenance]
      | semantic =>
        cases m with
        | confident tm =>
          cases tm with
          | mk cm dm =>
            cases dm with
            | structured =>
              refine ⟨fun _ => ⟨⟨cu, .semantic⟩, rfl⟩, ?_, ?_, ?_⟩ <;> simp [arbitrate, ArbiterDecision.provenance]
            | semantic =>
              refine ⟨?_, fun _ => ⟨⟨cm, .semantic⟩, rfl⟩, ?_, ?_⟩ <;> simp [arbitrate, ArbiterDecision.provenance]
        | hesitant =>
          refine ⟨fun _ => ⟨⟨cu, .semantic⟩, rfl⟩, ?_, ?_, ?_⟩ <;> simp [arbitrate, ArbiterDecision.provenance]
        | negative =>
          refine ⟨fun _ => ⟨⟨cu, .semantic⟩, rfl⟩, ?_, ?_, ?_⟩ <;> simp [arbitrate, ArbiterDecision.provenance]
  | miss =>
    cases m with
    | confident tm =>
      refine ⟨?_, fun _ => ⟨tm, rfl⟩, ?_, ?_⟩ <;> simp [arbitrate, ArbiterDecision.provenance]
    | hesitant =>
      cases mode <;>
        (refine ⟨?_, ?_, fun _ => ⟨rfl, rfl⟩, ?_⟩ <;> simp [arbitrate, ArbiterDecision.provenance])
    | negative =>
      refine ⟨?_, ?_, ?_, fun _ => ⟨rfl, rfl⟩⟩ <;> simp [arbitrate, ArbiterDecision.provenance]

end LegalAnonymizer.Spec.PriorityChain

#print axioms LegalAnonymizer.Spec.PriorityChain.universe_miss_not_imply_absent
#print axioms LegalAnonymizer.Spec.PriorityChain.concrete_universe_miss_not_imply_absent
#print axioms LegalAnonymizer.Spec.PriorityChain.universe_miss_never_vetoes_confident_model
#print axioms LegalAnonymizer.Spec.PriorityChain.one_way_override_preserves_protection
#print axioms LegalAnonymizer.Spec.PriorityChain.universe_hit_always_protects
#print axioms LegalAnonymizer.Spec.PriorityChain.structured_rule_always_wins
#print axioms LegalAnonymizer.Spec.PriorityChain.semantic_model_wins_when_confident
#print axioms LegalAnonymizer.Spec.PriorityChain.universe_hit_overrides_hesitant
#print axioms LegalAnonymizer.Spec.PriorityChain.hesitant_lightweight_masks_default
#print axioms LegalAnonymizer.Spec.PriorityChain.receipt_provenance_honest
