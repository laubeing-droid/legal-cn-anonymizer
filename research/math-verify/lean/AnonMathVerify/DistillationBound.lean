/-!
# DistillationBound — T4：教师软标签蒸馏误差分解的纯代数机器证明骨架

本文件将只读数学仓 `JurisLean.TrainedDecisionRealization` 的确定性误差-遗憾链
（`brier_excess_identity` / `payoff_error` / `decision_regret` / ERM 预言机不等式）
泛化到「教师软标签监督蒸馏」场景，在纯 Lean 4.30.0 核心库（零 Mathlib、零 `sorry`）下
完成全部**代数与确定性不等式层**的机器检查。

## 诚实边界说明
- **本文件已机证（确定性/代数层）**：
  1. 软标签教师-学生三角界（总误差 ≤ 学生贴近教师误差 + 教师相对真值底噪）；
  2. 多类（含 K=7 BIO 标签）L1 范数分解；
  3. 含教师底噪的非对称决策遗憾界（推广 `TrainedDecisionRealization.decision_regret`）；
  4. 纯银标自训练的盲区下界（若教师在盲区出错 ≥ γ 且学生贴近教师 ≤ η < γ，学生真误差必 ≥ γ - η）；
  5. 混合金标种子严格压低盲区底噪的线性缩放定理；
  6. 有限假设类（含 int8 量化参数网格）的 ERM 软标签预言机分解（一致收敛事件 ⇒ 总体风险界）。
- **待数学仓大改后接入 `Mathlib.MeasureTheory` 拼接（测度概率层）**：
  将 `LearningFiniteClass20261027.u01_1_iid_empirical_risk_uniform`（独立同分布文档级 Hoeffding 联合界，
  `finiteRadius n M δ = sqrt(log(2M/δ)/(2n))`）与本文件第 6 条预言机分解对接。
  本文件绝不把未在 Mathlib 中编译的测度段伪装为已证。

注：为在零 Mathlib 环境下保持精确无浮点误差，概率与损失采用定点整数标度 `S > 0`
（即整数 `q : Int` 代表有理数 `q / S`，等价于定点数算术；移回 `ℝ` 时同除以 `S` 或 `S²` 即可）。
-/

namespace LegalAnonymizer.Spec.DistillationBound

/-- 整数绝对值（返回 `Int` 以便直接与线性算术 `omega` 协作）。 -/
def iabs (x : Int) : Int :=
  if 0 ≤ x then x else -x

theorem iabs_nonneg (x : Int) : 0 ≤ iabs x := by
  unfold iabs; split <;> omega

theorem iabs_sub_comm (a b : Int) : iabs (a - b) = iabs (b - a) := by
  unfold iabs; split <;> split <;> omega

theorem iabs_triangle (a b c : Int) : iabs (a - c) ≤ iabs (a - b) + iabs (b - c) := by
  unfold iabs; split <;> split <;> split <;> omega

theorem iabs_reverse_triangle (a b c : Int) : iabs (b - c) - iabs (a - b) ≤ iabs (a - c) := by
  unfold iabs; split <;> split <;> split <;> omega

theorem iabs_le_iff (x E : Int) : iabs x ≤ E ↔ -E ≤ x ∧ x ≤ E := by
  unfold iabs; split <;> omega

theorem iabs_mul (a b : Int) : iabs (a * b) = iabs a * iabs b := by
  unfold iabs
  by_cases ha : 0 ≤ a
  · by_cases hb : 0 ≤ b
    · have hab : 0 ≤ a * b := Int.mul_nonneg ha hb
      simp [ha, hb, hab]
    · have hbn : 0 ≤ -b := by omega
      have hmul : 0 ≤ a * (-b) := Int.mul_nonneg ha hbn
      have hneg : -(a * b) = a * (-b) := (Int.mul_neg a b).symm
      by_cases hz : a * b = 0
      · have : a * (-b) = 0 := by omega
        simp [ha, hb, hz, this]
      · have hlt : ¬ (0 ≤ a * b) := by omega
        simp [ha, hb, hlt, hneg]
  · by_cases hb : 0 ≤ b
    · have han : 0 ≤ -a := by omega
      have hmul : 0 ≤ (-a) * b := Int.mul_nonneg han hb
      have hneg : -(a * b) = (-a) * b := (Int.neg_mul a b).symm
      by_cases hz : a * b = 0
      · have : (-a) * b = 0 := by omega
        simp [ha, hb, hz, this]
      · have hlt : ¬ (0 ≤ a * b) := by omega
        simp [ha, hb, hlt, hneg]
    · have han : 0 ≤ -a := by omega
      have hbn : 0 ≤ -b := by omega
      have hpos : 0 ≤ (-a) * (-b) := Int.mul_nonneg han hbn
      have heq : (-a) * (-b) = a * b := Int.neg_mul_neg a b
      have hab : 0 ≤ a * b := heq ▸ hpos
      simp [ha, hb, hab, heq]

theorem iabs_mul_le {a b E C : Int} (_hC : 0 ≤ C) (ha : iabs a ≤ E) (hb : iabs b ≤ C) :
    iabs (a * b) ≤ C * E := by
  rw [iabs_mul]
  have h1 : iabs a * iabs b ≤ E * iabs b := Int.mul_le_mul_of_nonneg_right ha (iabs_nonneg b)
  have hE : 0 ≤ E := Int.le_trans (iabs_nonneg a) ha
  have h2 : E * iabs b ≤ E * C := Int.mul_le_mul_of_nonneg_left hb hE
  have h3 : E * C = C * E := Int.mul_comm E C
  omega

/-! ### 1. 标度 Brier 超额恒等式（对齐 `JurisLean.FullMath.Probability.brier_excess_identity`） -/

/-- 标度 `S` 下的伯努利期望：`(S - p) * f false + p * f true`（真实期望乘以 `S`）。 -/
def expBernScaled (S p : Int) (f : Bool → Int) : Int :=
  (S - p) * f false + p * f true

/-- **引理 T4-1（Brier 软标签超额精确恒等式）**：
    若目标遵循真实概率 `p/S`，预测 `q/S` 相对最优预测 `p/S` 的期望平方误差超额
    严格等于 `S * (q - p)^2`（同除 `S^3` 即 `(q/S - p/S)^2`）。 -/
theorem brier_excess_identity_scaled (S p q : Int) :
    expBernScaled S p (fun y => (q - if y then S else 0) * (q - if y then S else 0)) -
    expBernScaled S p (fun y => (p - if y then S else 0) * (p - if y then S else 0)) =
      S * ((q - p) * (q - p)) := by
  unfold expBernScaled
  simp only [Bool.false_eq_true, ↓reduceIte, Int.sub_zero]
  have a1 : (q - S) * (q - S) = q * q - S * q - S * q + S * S := by
    simp [Int.mul_sub, Int.mul_comm]; omega
  have a2 : (p - S) * (p - S) = p * p - S * p - S * p + S * S := by
    simp [Int.mul_sub, Int.mul_comm]; omega
  have a3 : (q - p) * (q - p) = q * q - p * q - p * q + p * p := by
    simp [Int.mul_sub, Int.mul_comm]; omega
  rw [a1, a2, a3]
  simp [Int.mul_add, Int.mul_sub, Int.mul_comm, Int.mul_left_comm]
  omega

/-! ### 2. 软标签蒸馏总误差分解与 K=7 BIO 多类 L1 界 -/

/-- **引理 T4-2（单点教师-学生三角界）**：
    学生预测 `f` 相对真实条件概率 `pStar` 的偏差 ≤ 学生相对教师软标签 `pT` 的偏差 + 教师底噪。 -/
theorem distillation_pointwise_triangle (f pT pStar E_st epsT : Int)
    (hst : iabs (f - pT) ≤ E_st) (ht : iabs (pT - pStar) ≤ epsT) :
    iabs (f - pStar) ≤ E_st + epsT := by
  have htri := iabs_triangle f pT pStar
  omega

/-- 列表求和上的 L1 距离（适用于 K=7 BIO 标签向量：`O/B-PER/I-PER/B-ORG/I-ORG/B-ADDR/I-ADDR`）。 -/
def listL1 : List Int → List Int → Int
  | [], _ => 0
  | _, [] => 0
  | a :: as, b :: bs => iabs (a - b) + listL1 as bs

/-- **引理 T4-3（多类概率向量 L1 / TV 蒸馏三角界）**：
    对任意维数（含 K=7 BIO 类别）的同长概率向量，学生到真值的 L1 误差 ≤ 学生到教师 + 教师到真值。 -/
theorem listL1_triangle :
    ∀ (f pT pStar : List Int), f.length = pT.length → pT.length = pStar.length →
      listL1 f pStar ≤ listL1 f pT + listL1 pT pStar
  | [], [], [], _, _ => by simp [listL1]
  | a :: as, b :: bs, c :: cs, h1, h2 => by
    simp only [List.length_cons, Nat.succ.injEq] at h1 h2
    simp only [listL1]
    have hhead := iabs_triangle a b c
    have htail := listL1_triangle as bs cs h1 h2
    omega
  | [], _ :: _, _, h1, _ => by simp at h1
  | _ :: _, [], _, h1, _ => by simp at h1
  | _ :: _, _ :: _, [], _, h2 => by simp at h2

/-! ### 3. 含教师底噪的非对称决策遗憾界（推广 `TrainedDecisionRealization.decision_regret`） -/

/-- 标度预期收益（`reward a y` 为采取动作 `a ∈ {放行, 遮蔽}` 在真值 `y ∈ {非敏感, 敏感}` 下的效用/负代价）。 -/
def predictedValueScaled (S q : Int) (reward : Bool → Bool → Int) (a : Bool) : Int :=
  expBernScaled S q (reward a)

def greedyAction (S q : Int) (reward : Bool → Bool → Int) : Bool :=
  if predictedValueScaled S q reward false ≤ predictedValueScaled S q reward true
  then true else false

theorem greedyAction_maximizes (S q : Int) (reward : Bool → Bool → Int) (a : Bool) :
    predictedValueScaled S q reward a ≤ predictedValueScaled S q reward (greedyAction S q reward) := by
  unfold greedyAction
  split
  · cases a
    · assumption
    · exact Int.le_refl _
  · cases a
    · exact Int.le_refl _
    · omega

/-- **引理 T4-4（蒸馏决策估值误差界）**：
    若学生预测 `q` 相对教师 `pT` 误差 ≤ `E_st`，教师相对真值 `pStar` 误差 ≤ `epsT`，
    且动作敏感度（漏遮惩罚与误遮代价之差）≤ `C`，则估值误差 ≤ `C * (E_st + epsT)`。 -/
theorem distillation_payoff_error (S pStar pT q E_st epsT C : Int) (hC : 0 ≤ C)
    (reward : Bool → Bool → Int)
    (hst : iabs (q - pT) ≤ E_st) (ht : iabs (pT - pStar) ≤ epsT)
    (hsens : ∀ a, iabs (reward a true - reward a false) ≤ C) (a : Bool) :
    iabs (predictedValueScaled S pStar reward a - predictedValueScaled S q reward a) ≤
      C * (E_st + epsT) := by
  have herr : iabs (pStar - q) ≤ E_st + epsT := by
    rw [iabs_sub_comm]
    exact distillation_pointwise_triangle q pT pStar E_st epsT hst ht
  have hid : predictedValueScaled S pStar reward a - predictedValueScaled S q reward a =
      (pStar - q) * (reward a true - reward a false) := by
    unfold predictedValueScaled expBernScaled
    simp [Int.mul_sub, Int.mul_comm]
    omega
  rw [hid]
  exact iabs_mul_le hC herr (hsens a)

/-- **主定理 T4-5（蒸馏学生决策遗憾界——直接推广 `TrainedDecisionRealization.decision_regret`）**：
    使用蒸馏学生预测 `q` 做贪心门限决策时，相对任何动作 `a` 的真实期望遗憾上界为
    `2 * C * (E_st + epsT)`（其中 `epsT` 是黑盒教师自带的不可约底噪项）。 -/
theorem distillation_decision_regret (S pStar pT q E_st epsT C : Int) (hC : 0 ≤ C)
    (reward : Bool → Bool → Int)
    (hst : iabs (q - pT) ≤ E_st) (ht : iabs (pT - pStar) ≤ epsT)
    (hsens : ∀ a, iabs (reward a true - reward a false) ≤ C) (a : Bool) :
    predictedValueScaled S pStar reward a ≤
      predictedValueScaled S pStar reward (greedyAction S q reward) + 2 * C * (E_st + epsT) := by
  have ha := (iabs_le_iff _ _).mp (distillation_payoff_error S pStar pT q E_st epsT C hC reward hst ht hsens a)
  have hg := (iabs_le_iff _ _).mp (distillation_payoff_error S pStar pT q E_st epsT C hC reward hst ht hsens (greedyAction S q reward))
  have hopt := greedyAction_maximizes S q reward a
  have hassoc : 2 * C * (E_st + epsT) = 2 * (C * (E_st + epsT)) := Int.mul_assoc 2 C (E_st + epsT)
  rw [hassoc]
  omega

/-! ### 4. 纯银标盲区固化下界 & 人工金标种子破盲定理（支撑 §2 问 4） -/

/-- **定理 T4-6（纯银标盲区固化下界）**：
    在教师盲区样本上，若教师偏离真值至少 `gamma`（`|pT - pStar| ≥ gamma`），
    而学生仅靠银标蒸馏贴近教师至 `|f - pT| ≤ eta < gamma`，
    则学生对真值的误差必然至少为 `gamma - eta > 0`（学生越“听话”贴近教师，盲区固化越深！）。 -/
theorem pure_silver_blindspot_floor (f pT pStar gamma eta : Int)
    (ht_blind : gamma ≤ iabs (pT - pStar))
    (hst_close : iabs (f - pT) ≤ eta) :
    gamma - eta ≤ iabs (f - pStar) := by
  have hrev := iabs_reverse_triangle f pT pStar
  omega

/-- **定理 T4-7（人工金标混合严格压低盲区目标偏差）**：
    设总权重 `W = wSilver + wGold`（`wSilver ≥ 0, wGold > 0`），
    在盲区子空间用金标 `pStar` 按权重 `wGold` 混合教师银标 `pT`，
    混合 Bayes 目标 `pMix`（满足 `W * pMix = wSilver * pT + wGold * pStar`）
    到真值的标度距离严格缩减为原教师偏差的 `wSilver / W` 倍：
    `iabs (W * pMix - W * pStar) = wSilver * iabs (pT - pStar)`。 -/
theorem gold_mixture_shrinks_blindspot_bias (wSilver wGold pT pStar pMix : Int)
    (hws : 0 ≤ wSilver)
    (hmix : (wSilver + wGold) * pMix = wSilver * pT + wGold * pStar) :
    iabs ((wSilver + wGold) * pMix - (wSilver + wGold) * pStar) = wSilver * iabs (pT - pStar) := by
  have hdiff : (wSilver + wGold) * pMix - (wSilver + wGold) * pStar = wSilver * (pT - pStar) := by
    rw [hmix]
    simp [Int.add_mul, Int.mul_sub]
    omega
  rw [hdiff]
  unfold iabs
  by_cases hsign : pStar ≤ pT
  · have h0 : 0 ≤ pT - pStar := by omega
    have hmul : 0 ≤ wSilver * (pT - pStar) := Int.mul_nonneg hws h0
    simp [hsign, hmul]
  · have hneg : 0 ≤ -(pT - pStar) := by omega
    have hmul : 0 ≤ wSilver * -(pT - pStar) := Int.mul_nonneg hws hneg
    have hneg_eq : -(wSilver * (pT - pStar)) = wSilver * -(pT - pStar) := (Int.mul_neg wSilver (pT - pStar)).symm
    by_cases hzero : wSilver * (pT - pStar) = 0
    · have hmul0 : wSilver * -(pT - pStar) = 0 := by omega
      simp [hsign, hzero, hmul0]
    · have hlt : ¬ (0 ≤ wSilver * (pT - pStar)) := by omega
      simp [hsign, hlt, hneg_eq]

/-! ### 5. 有限假设类 ERM 软标签预言机不等式（对接 `LearningFiniteClass20261027`） -/

/-- **定理 T4-8（有限假设类近似 ERM 预言机分解）**：
    给定任意有限（或 int8 量化离散）假设类 `Theta`，若在好事件上对所有 `θ ∈ Theta` 有一致收敛
    `|R_T(θ) - Rhat_T(θ)| ≤ r`（其中 `r` 由 `LearningFiniteClass20261027.finiteRadius n M δ` 给出），
    且经验选参 `θHat ∈ Theta` 在 `opt` 误差内最小化经验软标签风险 `Rhat_T`，
    则对任意对比假设 `θStar ∈ Theta`（特别是最优近似解 `θ_approx`）：
    `R_T(θHat) ≤ R_T(θStar) + 2 * r + opt`。 -/
theorem finite_class_erm_soft_oracle {Θ : Type}
    (memTheta : Θ → Prop)
    (riskT empRiskT : Θ → Int)
    (thetaHat thetaStar : Θ) (r opt : Int)
    (hhat_mem : memTheta thetaHat)
    (hstar_mem : memTheta thetaStar)
    (huniform : ∀ θ, memTheta θ → iabs (riskT θ - empRiskT θ) ≤ r)
    (herm : empRiskT thetaHat ≤ empRiskT thetaStar + opt) :
    riskT thetaHat ≤ riskT thetaStar + 2 * r + opt := by
  have h1 := (iabs_le_iff _ _).mp (huniform thetaHat hhat_mem)
  have h2 := (iabs_le_iff _ _).mp (huniform thetaStar hstar_mem)
  omega

end LegalAnonymizer.Spec.DistillationBound

#print axioms LegalAnonymizer.Spec.DistillationBound.brier_excess_identity_scaled
#print axioms LegalAnonymizer.Spec.DistillationBound.distillation_pointwise_triangle
#print axioms LegalAnonymizer.Spec.DistillationBound.listL1_triangle
#print axioms LegalAnonymizer.Spec.DistillationBound.distillation_payoff_error
#print axioms LegalAnonymizer.Spec.DistillationBound.distillation_decision_regret
#print axioms LegalAnonymizer.Spec.DistillationBound.pure_silver_blindspot_floor
#print axioms LegalAnonymizer.Spec.DistillationBound.gold_mixture_shrinks_blindspot_bias
#print axioms LegalAnonymizer.Spec.DistillationBound.finite_class_erm_soft_oracle
