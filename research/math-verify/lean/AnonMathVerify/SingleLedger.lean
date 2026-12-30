/-!
# SingleLedger — 产出 4 §1.1 & §1.3 形式化规格、四性质机器证明与精准反例

本文件位于 `legal-cn-anonymizer工作区\数学验证\lean\`，不修改只读数学仓 `legal-math-modeling`。
工具链：`leanprover/lean4:v4.30.0`（纯 Lean 4 核心库，零 Mathlib 外部依赖，零 `sorry`）。

## 与产出 4 §1 的对齐与移植说明
- 产出 4 §1 原稿引入 `Mathlib.Data.Finset.Basic` 与 `Mathlib.Data.List.Nodup`，但仅使用
  `List.Nodup` 与成员判定 `∈`。在 Lean 4.30.0 核心库中 `List.Nodup` 已内置；集合成员
  `sensitiveMentions` / `sensitiveSurfaces` / `plainTexts` 以去重列表 `List.eraseDups`
  实现，与 `Finset` 的 `∈` 语义严格等价（见 `mem_sensitiveMentions_iff` 等引理）。
- 全部核心数据结构与操作（`SurfaceKey`、`UnknownId`、`isReservedVar`、`DocToken`、`Ledger`、
  `SameEntityLink`、`keys`、`vals`、`fwd`、`bwd`、`scrub`、`restore`、`renderSurface`、
  `IsCompleteFor`、`IsDisjointInjective`、`IsReversibleOn`、`IsCleanOn`、`LNDoc`、
  `LNDoc.isClosed`、`instantiate`、`renderNominal`、`SeparatedAnonymizationLedgers`）
  与产出 4 保持定义一致。

## 核心数学审计发现（已机证）
1. **反例（`counterexample_disjointInjective_not_reversible`）**：
   产出 4 §1.2 表述「②不撞 ⇒ ③可逆（无需其他假设）」在词元级 `restore L (scrub L doc) = doc`
   上存在反例：当账外存在 `splitTag = some _` 的槽位时，`scrub` 退回 `k.surface`，
   `restore` 重建为 `{ surface := k.surface, splitTag := none }`，丢失 `splitTag`！
2. **精确刻画**：
   - 表面文本往返 `renderSurface (restore L (scrub L doc)) = renderSurface doc` 确实只需 ②不撞；
   - 词元级严格往返 `IsReversibleOn` 在「②不撞」下的**充要条件**是：所有账外槽位均满足 `k.splitTag = none`
     （特别地，「①齐 ∧ ②不撞」充分推出严格词元级可逆）。
3. **④净 ↔ ①齐（在 ②不撞 下）**：
   不仅 ①齐 ∧ ②不撞 ⇒ ④净，而且 ④净 无条件推出 ①齐（任一敏感提及漏记必击穿 ④净）。
-/

namespace LegalAnonymizer.Spec.SingleLedger

/-! ### 1. 基础数据结构与双读向（对齐产出 4 §1.1） -/

/-- 账本写法键：默认 `splitTag = none`，一种写法一个未知数，机器不自动并槽；
    仅对 #15 同名不同人赋予相异 `splitTag` 拆成两个独立纯代号未知数，还原皆翻回 `surface`。 -/
structure SurfaceKey where
  surface  : String
  splitTag : Option String := none
deriving DecidableEq, Repr

abbrev UnknownId := String

/-- 保留形式规则变量：账本分配的未知数不得占用规则变量 X/Y/Z。 -/
def isReservedVar (u : UnknownId) : Bool :=
  u == "X" || u == "Y" || u == "Z"

/-- 文档切分后的最小词元流：需换名的当事人写法出现 vs 不可变普通文本/保留值。 -/
inductive DocToken (α : Type) where
  | plain (text : String)
  | slot  (val  : α)
deriving DecidableEq, Repr

/-- 核心对象：【一本账】 L = {(写法键 ↔ 纯代号未知数)} 的有限映射表。 -/
structure Ledger where
  entries : List (SurfaceKey × UnknownId)
deriving DecidableEq, Repr

/-- 【仅给 JC 用】同实体等价记录：专供「以下简称」场景——两个写法在账本 L 中各记各的号，
    机器绝不并槽，仅在旁路附表多记一条同实体关系供 JC 消费。 -/
structure SameEntityLink where
  lhsId    : UnknownId
  rhsId    : UnknownId
  evidence : String
deriving DecidableEq, Repr

def Ledger.keys (L : Ledger) : List SurfaceKey := L.entries.map Prod.fst
def Ledger.vals (L : Ledger) : List UnknownId  := L.entries.map Prod.snd

/-- 正向查账（翻过去：写法键 → 纯代号未知数）。 -/
def Ledger.fwd (L : Ledger) (k : SurfaceKey) : Option UnknownId :=
  (L.entries.find? (fun p => p.1 == k)).map Prod.snd

/-- 反向查账（翻回来：纯代号未知数 → 原写法键，其 `.surface` 即原文写法）。 -/
def Ledger.bwd (L : Ledger) (u : UnknownId) : Option SurfaceKey :=
  (L.entries.find? (fun p => p.2 == u)).map Prod.fst

/-- 读向 1（翻过去 = 脱敏）：单趟按账本 L 将入账写法映为未知数；未入账者原样裸留（显露不齐）。 -/
def scrub (L : Ledger) (doc : List (DocToken SurfaceKey)) : List (DocToken String) :=
  doc.map fun
    | .plain s => .plain s
    | .slot k  => match L.fwd k with
                  | some u => .slot u
                  | none   => .slot k.surface

/-- 读向 2（翻回来 = 还原）：单趟按同一本账的逆向 L⁻¹ 将未知数翻回原写法键。 -/
def restore (L : Ledger) (san : List (DocToken String)) : List (DocToken SurfaceKey) :=
  san.map fun
    | .plain s => .plain s
    | .slot u  => match L.bwd u with
                  | some k => .slot k
                  | none   => .slot { surface := u }

/-- 渲染为最终纯文本：同名不同人的两个号经 `restore` 后皆渲染为同一原写法 `k.surface`。 -/
def renderSurface (doc : List (DocToken SurfaceKey)) : List String :=
  doc.map fun
    | .plain s => s
    | .slot k  => k.surface

/-- 文档中需换名的当事人写法键集合 S(D)（去重列表，与 Finset 成员语义等价）。 -/
def sensitiveMentions (doc : List (DocToken SurfaceKey)) : List SurfaceKey :=
  (doc.filterMap fun | .slot k => some k | .plain _ => none).eraseDups

/-- 文档中需换名的原文写法字面集合。 -/
def sensitiveSurfaces (doc : List (DocToken SurfaceKey)) : List String :=
  (doc.filterMap fun | .slot k => some k.surface | .plain _ => none).eraseDups

/-- 文档中普通保留文本集合。 -/
def plainTexts (doc : List (DocToken SurfaceKey)) : List String :=
  (doc.filterMap fun | .plain s => some s | .slot _ => none).eraseDups

/-! ### 2. 四条主数学性质定义 -/

/-- 性质 ① · 齐（Complete）：原文需换名的敏感提及 ⊆ L 的键集。 -/
def Ledger.IsCompleteFor (L : Ledger) (doc : List (DocToken SurfaceKey)) : Prop :=
  ∀ k ∈ sensitiveMentions doc, k ∈ L.keys

/-- 性质 ② · 不撞（Injective & Fresh）：键不重、值不重、不撞保留变量且不撞原文敏感字面或普通文本。 -/
def Ledger.IsDisjointInjective (L : Ledger) (doc : List (DocToken SurfaceKey)) : Prop :=
  L.keys.Nodup ∧
  L.vals.Nodup ∧
  (∀ u ∈ L.vals, isReservedVar u = false) ∧
  (∀ u ∈ L.vals, u ∉ sensitiveSurfaces doc ∧ u ∉ plainTexts doc)

/-- 性质 ③ · 可逆（Reversible）：词元级往返恒等。 -/
def Ledger.IsReversibleOn (L : Ledger) (doc : List (DocToken SurfaceKey)) : Prop :=
  restore L (scrub L doc) = doc

/-- 性质 ④ · 净（Clean）：假名稿中所有槽位皆为账内纯代号且不含原文敏感字面。 -/
def Ledger.IsCleanOn (L : Ledger) (doc : List (DocToken SurfaceKey)) : Prop :=
  ∀ tok ∈ scrub L doc, match tok with
    | .plain _ => True
    | .slot s  => s ∈ L.vals ∧ s ∉ sensitiveSurfaces doc

/-! ### 3. 辅助引理：eraseDups 成员等价性与 fwd/bwd 双向查找性质 -/

private theorem mem_eraseDups_iff {α : Type} [BEq α] [LawfulBEq α] (xs : List α) (x : α) :
    x ∈ xs.eraseDups ↔ x ∈ xs :=
  List.mem_eraseDups

theorem mem_sensitiveMentions_iff (doc : List (DocToken SurfaceKey)) (k : SurfaceKey) :
    k ∈ sensitiveMentions doc ↔ DocToken.slot k ∈ doc := by
  unfold sensitiveMentions
  rw [mem_eraseDups_iff, List.mem_filterMap]
  constructor
  · rintro ⟨tok, hmem, hsome⟩
    cases tok with
    | plain _ => simp at hsome
    | slot k' =>
      simp at hsome
      subst hsome
      exact hmem
  · intro hmem
    exact ⟨.slot k, hmem, rfl⟩

theorem mem_sensitiveSurfaces_iff (doc : List (DocToken SurfaceKey)) (s : String) :
    s ∈ sensitiveSurfaces doc ↔ ∃ k, DocToken.slot k ∈ doc ∧ k.surface = s := by
  unfold sensitiveSurfaces
  rw [mem_eraseDups_iff, List.mem_filterMap]
  constructor
  · rintro ⟨tok, hmem, hsome⟩
    cases tok with
    | plain _ => simp at hsome
    | slot k =>
      simp at hsome
      exact ⟨k, hmem, hsome⟩
  · rintro ⟨k, hmem, rfl⟩
    exact ⟨.slot k, hmem, rfl⟩

theorem mem_plainTexts_iff (doc : List (DocToken SurfaceKey)) (s : String) :
    s ∈ plainTexts doc ↔ DocToken.plain s ∈ doc := by
  unfold plainTexts
  rw [mem_eraseDups_iff, List.mem_filterMap]
  constructor
  · rintro ⟨tok, hmem, hsome⟩
    cases tok with
    | plain s' =>
      simp at hsome
      subst hsome
      exact hmem
    | slot _ => simp at hsome
  · intro hmem
    exact ⟨.plain s, hmem, rfl⟩

private theorem findFwd_mem :
    ∀ (es : List (SurfaceKey × UnknownId)) (k : SurfaceKey) (u : UnknownId),
      (es.find? (fun p => p.1 == k)).map Prod.snd = some u → (k, u) ∈ es
  | [], _, _, h => by simp at h
  | (k', u') :: rest, k, u, h => by
    simp only [List.find?] at h
    by_cases hk : k' = k
    · subst hk
      simp at h
      subst h
      exact List.Mem.head _
    · have hbeq : (k' == k) = false := beq_false_of_ne hk
      rw [hbeq] at h
      exact List.Mem.tail _ (findFwd_mem rest k u h)

private theorem findBwd_mem :
    ∀ (es : List (SurfaceKey × UnknownId)) (u : UnknownId) (k : SurfaceKey),
      (es.find? (fun p => p.2 == u)).map Prod.fst = some k → (k, u) ∈ es
  | [], _, _, h => by simp at h
  | (k', u') :: rest, u, k, h => by
    simp only [List.find?] at h
    by_cases hu : u' = u
    · subst hu
      simp at h
      subst h
      exact List.Mem.head _
    · have hbeq : (u' == u) = false := beq_false_of_ne hu
      rw [hbeq] at h
      exact List.Mem.tail _ (findBwd_mem rest u k h)

private theorem findFwd_of_mem :
    ∀ (es : List (SurfaceKey × UnknownId)) (k : SurfaceKey) (u : UnknownId),
      (es.map Prod.fst).Nodup → (k, u) ∈ es →
      (es.find? (fun p => p.1 == k)).map Prod.snd = some u
  | [], _, _, _, hmem => by cases hmem
  | (k', u') :: rest, k, u, hnodup, hmem => by
    simp only [List.map_cons, List.nodup_cons] at hnodup
    obtain ⟨hnotmem, hrest_nodup⟩ := hnodup
    cases hmem with
    | head =>
      simp [List.find?]
    | tail _ htail =>
      have hne : k' ≠ k := by
        intro heq
        subst heq
        exact hnotmem (List.mem_map.mpr ⟨(k', u), htail, rfl⟩)
      have hbeq : (k' == k) = false := beq_false_of_ne hne
      simp only [List.find?, hbeq]
      exact findFwd_of_mem rest k u hrest_nodup htail

private theorem findBwd_of_mem :
    ∀ (es : List (SurfaceKey × UnknownId)) (k : SurfaceKey) (u : UnknownId),
      (es.map Prod.snd).Nodup → (k, u) ∈ es →
      (es.find? (fun p => p.2 == u)).map Prod.fst = some k
  | [], _, _, _, hmem => by cases hmem
  | (k', u') :: rest, k, u, hnodup, hmem => by
    simp only [List.map_cons, List.nodup_cons] at hnodup
    obtain ⟨hnotmem, hrest_nodup⟩ := hnodup
    cases hmem with
    | head =>
      simp [List.find?]
    | tail _ htail =>
      have hne : u' ≠ u := by
        intro heq
        subst heq
        exact hnotmem (List.mem_map.mpr ⟨(k, u'), htail, rfl⟩)
      have hbeq : (u' == u) = false := beq_false_of_ne hne
      simp only [List.find?, hbeq]
      exact findBwd_of_mem rest k u hrest_nodup htail

private theorem findFwd_eq_none_of_not_mem :
    ∀ (es : List (SurfaceKey × UnknownId)) (k : SurfaceKey),
      k ∉ es.map Prod.fst → (es.find? (fun p => p.1 == k)).map Prod.snd = none
  | [], _, _ => rfl
  | (k', u') :: rest, k, hnot => by
    simp only [List.map_cons, List.mem_cons, not_or] at hnot
    obtain ⟨hne_symm, hnot_rest⟩ := hnot
    have hbeq : (k' == k) = false := beq_false_of_ne (Ne.symm hne_symm)
    simp only [List.find?, hbeq]
    exact findFwd_eq_none_of_not_mem rest k hnot_rest

private theorem findBwd_eq_none_of_not_mem :
    ∀ (es : List (SurfaceKey × UnknownId)) (u : UnknownId),
      u ∉ es.map Prod.snd → (es.find? (fun p => p.2 == u)).map Prod.fst = none
  | [], _, _ => rfl
  | (k', u') :: rest, u, hnot => by
    simp only [List.map_cons, List.mem_cons, not_or] at hnot
    obtain ⟨hne_symm, hnot_rest⟩ := hnot
    have hbeq : (u' == u) = false := beq_false_of_ne (Ne.symm hne_symm)
    simp only [List.find?, hbeq]
    exact findBwd_eq_none_of_not_mem rest u hnot_rest

theorem mem_of_fwd_eq_some {L : Ledger} {k : SurfaceKey} {u : UnknownId}
    (h : L.fwd k = some u) : (k, u) ∈ L.entries :=
  findFwd_mem L.entries k u h

theorem mem_of_bwd_eq_some {L : Ledger} {u : UnknownId} {k : SurfaceKey}
    (h : L.bwd u = some k) : (k, u) ∈ L.entries :=
  findBwd_mem L.entries u k h

theorem fwd_eq_some_of_mem {L : Ledger} {k : SurfaceKey} {u : UnknownId}
    (hkeys : L.keys.Nodup) (hmem : (k, u) ∈ L.entries) : L.fwd k = some u :=
  findFwd_of_mem L.entries k u hkeys hmem

theorem bwd_eq_some_of_mem {L : Ledger} {k : SurfaceKey} {u : UnknownId}
    (hvals : L.vals.Nodup) (hmem : (k, u) ∈ L.entries) : L.bwd u = some k :=
  findBwd_of_mem L.entries k u hvals hmem

theorem fwd_eq_none_of_not_mem {L : Ledger} {k : SurfaceKey}
    (h : k ∉ L.keys) : L.fwd k = none :=
  findFwd_eq_none_of_not_mem L.entries k h

theorem bwd_eq_none_of_not_mem {L : Ledger} {u : UnknownId}
    (h : u ∉ L.vals) : L.bwd u = none :=
  findBwd_eq_none_of_not_mem L.entries u h

theorem fwd_exists_of_mem_keys {L : Ledger} {k : SurfaceKey}
    (hkeys : L.keys.Nodup) (hk : k ∈ L.keys) : ∃ u, L.fwd k = some u ∧ u ∈ L.vals := by
  obtain ⟨⟨k', u⟩, hmem, rfl⟩ := List.mem_map.mp hk
  exact ⟨u, fwd_eq_some_of_mem hkeys hmem, List.mem_map.mpr ⟨(k', u), hmem, rfl⟩⟩

theorem bwd_exists_of_mem_vals {L : Ledger} {u : UnknownId}
    (hvals : L.vals.Nodup) (hu : u ∈ L.vals) : ∃ k, L.bwd u = some k ∧ k ∈ L.keys := by
  obtain ⟨⟨k, u'⟩, hmem, rfl⟩ := List.mem_map.mp hu
  exact ⟨k, bwd_eq_some_of_mem hvals hmem, List.mem_map.mpr ⟨(k, u'), hmem, rfl⟩⟩

/-! ### 4. 性质 ②：单射不撞与可判定布尔桥接（PO-CORE-1 部分） -/

/-- 正反向查账互相抵消（L.vals.Nodup 保证 fwd 后 bwd 精准还原原键）。 -/
theorem bwd_fwd_eq_some {L : Ledger} {k : SurfaceKey} {u : UnknownId}
    (hvals : L.vals.Nodup) (hfwd : L.fwd k = some u) : L.bwd u = some k :=
  bwd_eq_some_of_mem hvals (mem_of_fwd_eq_some hfwd)

/-- 反正向查账互相抵消（L.keys.Nodup 保证 bwd 后 fwd 精准还原原未知数）。 -/
theorem fwd_bwd_eq_some {L : Ledger} {u : UnknownId} {k : SurfaceKey}
    (hkeys : L.keys.Nodup) (hbwd : L.bwd u = some k) : L.fwd k = some u :=
  fwd_eq_some_of_mem hkeys (mem_of_bwd_eq_some hbwd)

/-- 正向单射：不同写法键不会撞成同一个未知数。 -/
theorem fwd_injective {L : Ledger} {k₁ k₂ : SurfaceKey} {u : UnknownId}
    (hvals : L.vals.Nodup) (h1 : L.fwd k₁ = some u) (h2 : L.fwd k₂ = some u) : k₁ = k₂ := by
  have b1 := bwd_fwd_eq_some hvals h1
  have b2 := bwd_fwd_eq_some hvals h2
  rw [b1] at b2
  exact Option.some.inj b2

/-- 反向单射：不同未知数不会翻回同一个写法键。 -/
theorem bwd_injective {L : Ledger} {u₁ u₂ : UnknownId} {k : SurfaceKey}
    (hkeys : L.keys.Nodup) (h1 : L.bwd u₁ = some k) (h2 : L.bwd u₂ = some k) : u₁ = u₂ := by
  have f1 := fwd_bwd_eq_some hkeys h1
  have f2 := fwd_bwd_eq_some hkeys h2
  rw [f1] at f2
  exact Option.some.inj f2

/-- 新鲜性推论：账本产出的任意未知数不撞保留变量、不撞原文敏感字面、不撞普通文本。 -/
theorem freshness_of_fwd {L : Ledger} {doc : List (DocToken SurfaceKey)}
    {k : SurfaceKey} {u : UnknownId}
    (hdj : L.IsDisjointInjective doc) (hfwd : L.fwd k = some u) :
    isReservedVar u = false ∧ u ∉ sensitiveSurfaces doc ∧ u ∉ plainTexts doc := by
  obtain ⟨_, _, hres, hfresh⟩ := hdj
  have hu : u ∈ L.vals := List.mem_map.mpr ⟨(k, u), mem_of_fwd_eq_some hfwd, rfl⟩
  exact ⟨hres u hu, (hfresh u hu).1, (hfresh u hu).2⟩

/-- 可执行无重复判定函数。 -/
def checkNodupBool {α : Type} [BEq α] : List α → Bool
  | []      => true
  | x :: xs => !(xs.elem x) && checkNodupBool xs

theorem checkNodupBool_iff {α : Type} [BEq α] [LawfulBEq α] :
    ∀ xs : List α, checkNodupBool xs = true ↔ xs.Nodup
  | [] => by simp [checkNodupBool]
  | x :: xs => by
    simp [checkNodupBool, List.nodup_cons, checkNodupBool_iff xs]

/-- 可执行「② 不撞」布尔校验器（供工程实现与性质检查直接对表）。 -/
def checkLedgerDisjointBool (L : Ledger) (doc : List (DocToken SurfaceKey)) : Bool :=
  let sens := sensitiveSurfaces doc
  let pln  := plainTexts doc
  checkNodupBool L.keys &&
  checkNodupBool L.vals &&
  L.vals.all (fun u => !isReservedVar u && !sens.elem u && !pln.elem u)

theorem checkLedgerDisjointBool_iff (L : Ledger) (doc : List (DocToken SurfaceKey)) :
    checkLedgerDisjointBool L doc = true ↔ L.IsDisjointInjective doc := by
  unfold checkLedgerDisjointBool Ledger.IsDisjointInjective
  simp only [Bool.and_eq_true, List.all_eq_true, Bool.not_eq_true',
    List.elem_eq_mem, decide_eq_false_iff_not, checkNodupBool_iff]
  constructor
  · rintro ⟨⟨hkeys, hvals⟩, hall⟩
    refine ⟨hkeys, hvals, ?_, ?_⟩
    · intro u hu
      exact (hall u hu).1.1
    · intro u hu
      exact ⟨(hall u hu).1.2, (hall u hu).2⟩
  · rintro ⟨hkeys, hvals, hres, hfresh⟩
    refine ⟨⟨hkeys, hvals⟩, ?_⟩
    intro u hu
    exact ⟨⟨hres u hu, (hfresh u hu).1⟩, (hfresh u hu).2⟩

/-! ### 5. 性质 ③：往返恒等定理与精准反例（PO-CORE-1） -/

/-- **精准反例**：仅靠 `IsDisjointInjective`（不含 `IsCompleteFor`）不能推出词元级 `IsReversibleOn`！
    当文档中存在未入账且 `splitTag ≠ none` 的槽位时，`scrub` 退化为纯字符串 `k.surface`，
    `restore` 只能重建出 `splitTag = none`，从而丢失拆分标签。 -/
theorem counterexample_disjointInjective_not_reversible :
    let L : Ledger := { entries := [] }
    let doc : List (DocToken SurfaceKey) := [.slot { surface := "张伟", splitTag := some "plaintiff" }]
    L.IsDisjointInjective doc ∧ ¬ L.IsReversibleOn doc := by
  refine ⟨?_, ?_⟩
  · refine ⟨by simp [Ledger.keys], by simp [Ledger.vals], ?_, ?_⟩
    · intro u hu; simp [Ledger.vals] at hu
    · intro u hu; simp [Ledger.vals] at hu
  · intro hrev
    unfold Ledger.IsReversibleOn scrub restore Ledger.fwd Ledger.bwd at hrev
    simp at hrev

/-- **表面文本往返定理（仅需 ②不撞，无需 ①齐）**：
    即便账本不齐，只要满足 ②不撞（含未知数对原文敏感字面新鲜），
    `renderSurface (restore L (scrub L doc)) = renderSurface doc` 恒成立！ -/
theorem surface_roundtrip_of_disjointInjective (L : Ledger) (doc : List (DocToken SurfaceKey))
    (hdj : L.IsDisjointInjective doc) :
    renderSurface (restore L (scrub L doc)) = renderSurface doc := by
  obtain ⟨_, hvals, _, hfresh⟩ := hdj
  unfold renderSurface restore scrub
  rw [List.map_map, List.map_map]
  apply List.map_congr_left
  intro tok htok
  cases tok with
  | plain s => rfl
  | slot k =>
    simp only [Function.comp_apply]
    cases hfwd : L.fwd k with
    | some u =>
      have hbwd : L.bwd u = some k := bwd_fwd_eq_some hvals hfwd
      simp [hbwd]
    | none =>
      have hsurf_mem : k.surface ∈ sensitiveSurfaces doc :=
        (mem_sensitiveSurfaces_iff doc k.surface).mpr ⟨k, htok, rfl⟩
      have hnot_val : k.surface ∉ L.vals := by
        intro hval
        exact (hfresh k.surface hval).1 hsurf_mem
      have hbwd : L.bwd k.surface = none := bwd_eq_none_of_not_mem hnot_val
      simp [hbwd]

/-- **词元级严格往返的充要刻画（在 ②不撞 下）**：
    当 `L.IsDisjointInjective doc` 成立时，`restore L (scrub L doc) = doc`
    当且仅当所有未入账的敏感槽位均满足 `splitTag = none`。 -/
theorem reversible_iff_outside_splitTag_none (L : Ledger) (doc : List (DocToken SurfaceKey))
    (hdj : L.IsDisjointInjective doc) :
    L.IsReversibleOn doc ↔ (∀ k ∈ sensitiveMentions doc, k ∉ L.keys → k.splitTag = none) := by
  obtain ⟨hkeys, hvals, _, hfresh⟩ := hdj
  constructor
  · intro hrev k hmem hnotk
    have htok : DocToken.slot k ∈ doc := (mem_sensitiveMentions_iff doc k).mp hmem
    have hfwd : L.fwd k = none := fwd_eq_none_of_not_mem hnotk
    have hsurf_mem : k.surface ∈ sensitiveSurfaces doc :=
      (mem_sensitiveSurfaces_iff doc k.surface).mpr ⟨k, htok, rfl⟩
    have hnot_val : k.surface ∉ L.vals := fun hv => (hfresh k.surface hv).1 hsurf_mem
    have hbwd : L.bwd k.surface = none := bwd_eq_none_of_not_mem hnot_val
    unfold Ledger.IsReversibleOn restore scrub at hrev
    rw [List.map_map] at hrev
    have hmap_id : ∀ t ∈ doc,
        ((fun
          | DocToken.plain s => DocToken.plain s
          | DocToken.slot u => match L.bwd u with
              | some k => DocToken.slot k
              | none => DocToken.slot { surface := u }) ∘
         (fun
          | DocToken.plain s => DocToken.plain s
          | DocToken.slot k => match L.fwd k with
              | some u => DocToken.slot u
              | none => DocToken.slot k.surface)) t = t := by
      have hlen := List.map_eq_iff.mp hrev
      intro t ht
      -- extract pointwise equality via List.ext_getElem
      obtain ⟨i, hi, rfl⟩ := List.mem_iff_getElem.mp ht
      have hget := congrArg (fun l => l[i]?) hrev
      simp [hi] at hget
      exact hget
    have heq := hmap_id (.slot k) htok
    simp [Function.comp_apply, hfwd, hbwd] at heq
    have htag := congrArg SurfaceKey.splitTag heq
    exact htag.symm
  · intro houtside
    unfold Ledger.IsReversibleOn restore scrub
    rw [List.map_map]
    refine Eq.trans ?_ (List.map_id doc)
    apply List.map_congr_left
    intro tok htok
    cases tok with
    | plain s => rfl
    | slot k =>
      simp only [Function.comp_apply, id_eq]
      cases hfwd : L.fwd k with
      | some u =>
        have hbwd : L.bwd u = some k := bwd_fwd_eq_some hvals hfwd
        simp [hbwd]
      | none =>
        have hnotk : k ∉ L.keys := by
          intro hk
          obtain ⟨u, hu, _⟩ := fwd_exists_of_mem_keys hkeys hk
          rw [hfwd] at hu
          cases hu
        have hmem : k ∈ sensitiveMentions doc := (mem_sensitiveMentions_iff doc k).mpr htok
        have htag : k.splitTag = none := houtside k hmem hnotk
        have hsurf_mem : k.surface ∈ sensitiveSurfaces doc :=
          (mem_sensitiveSurfaces_iff doc k.surface).mpr ⟨k, htok, rfl⟩
        have hnot_val : k.surface ∉ L.vals := fun hv => (hfresh k.surface hv).1 hsurf_mem
        have hbwd : L.bwd k.surface = none := bwd_eq_none_of_not_mem hnot_val
        simp [hbwd]
        cases k with
        | mk surf tag =>
          simp only at htag
          subst htag
          rfl

/-- **主定理 1（强形式：① 齐 ∧ ② 不撞 ⇒ ③ 词元级严格可逆）**。 -/
theorem reversible_of_complete_and_disjointInjective (L : Ledger) (doc : List (DocToken SurfaceKey))
    (hcomp : L.IsCompleteFor doc) (hdj : L.IsDisjointInjective doc) :
    L.IsReversibleOn doc :=
  (reversible_iff_outside_splitTag_none L doc hdj).mpr fun k hmem hnotk =>
    False.elim (hnotk (hcomp k hmem))

/-! ### 6. 同名拆号定理（#15：两个真实主体不可撞成一个 ID） -/

/-- 同名不同人（相同 `surface`、相异 `splitTag`）只要双双入账且满足 ②不撞，
    必分配两个严格不同的纯代号未知数。 -/
theorem homonym_split_distinct_ids {L : Ledger} {doc : List (DocToken SurfaceKey)}
    {k₁ k₂ : SurfaceKey}
    (hdj : L.IsDisjointInjective doc)
    (hk₁ : k₁ ∈ L.keys) (hk₂ : k₂ ∈ L.keys)
    (hdiff : k₁.splitTag ≠ k₂.splitTag) :
    ∃ u₁ u₂, L.fwd k₁ = some u₁ ∧ L.fwd k₂ = some u₂ ∧ u₁ ≠ u₂ := by
  obtain ⟨hkeys, hvals, _, _⟩ := hdj
  obtain ⟨u₁, hu₁, _⟩ := fwd_exists_of_mem_keys hkeys hk₁
  obtain ⟨u₂, hu₂, _⟩ := fwd_exists_of_mem_keys hkeys hk₂
  refine ⟨u₁, u₂, hu₁, hu₂, ?_⟩
  intro heq
  subst heq
  have hk_eq : k₁ = k₂ := fwd_injective hvals hu₁ hu₂
  exact hdiff (congrArg SurfaceKey.splitTag hk_eq)

/-- 同名拆号双端性质：在脱敏稿中分为不同纯代号，词元级还原保留各自 `splitTag`，
    表面渲染则双双精准翻回原写法 `s`。 -/
theorem homonym_split_roundtrip_and_render {L : Ledger} {s : String}
    {t₁ t₂ : Option String}
    (hne : t₁ ≠ t₂)
    (hk₁ : { surface := s, splitTag := t₁ : SurfaceKey } ∈ L.keys)
    (hk₂ : { surface := s, splitTag := t₂ : SurfaceKey } ∈ L.keys)
    (hdj : L.IsDisjointInjective [.slot { surface := s, splitTag := t₁ }, .slot { surface := s, splitTag := t₂ }]) :
    let k₁ : SurfaceKey := { surface := s, splitTag := t₁ }
    let k₂ : SurfaceKey := { surface := s, splitTag := t₂ }
    let doc : List (DocToken SurfaceKey) := [.slot k₁, .slot k₂]
    (∃ u₁ u₂, u₁ ≠ u₂ ∧ scrub L doc = [.slot u₁, .slot u₂]) ∧
    restore L (scrub L doc) = doc ∧
    renderSurface (restore L (scrub L doc)) = [s, s] := by
  intro k₁ k₂ doc
  have hcomp : L.IsCompleteFor doc := by
    intro k hk
    have hmem := (mem_sensitiveMentions_iff doc k).mp hk
    simp only [doc, List.mem_cons, List.not_mem_nil, or_false] at hmem
    rcases hmem with h1 | h2
    · injection h1 with h1'; subst h1'; exact hk₁
    · injection h2 with h2'; subst h2'; exact hk₂
  obtain ⟨u₁, u₂, hf₁, hf₂, hun⟩ := homonym_split_distinct_ids hdj hk₁ hk₂ hne
  have hrev : restore L (scrub L doc) = doc :=
    reversible_of_complete_and_disjointInjective L doc hcomp hdj
  refine ⟨⟨u₁, u₂, hun, ?_⟩, hrev, ?_⟩
  · simp [doc, k₁, k₂, scrub, hf₁, hf₂]
  · rw [hrev]; rfl

/-- 反面必要性：若遗漏 `splitTag`（同为 `none`），则相同写法坍缩为同一个 `SurfaceKey`，
    在 `L.keys.Nodup` 下绝不可能拥有两个独立槽位。 -/
theorem homonym_without_splitTag_collapses {k₁ k₂ : SurfaceKey}
    (hsurf : k₁.surface = k₂.surface) (ht1 : k₁.splitTag = none) (ht2 : k₂.splitTag = none) :
    k₁ = k₂ := by
  cases k₁; cases k₂
  simp only at hsurf ht1 ht2
  subst hsurf; subst ht1; subst ht2
  rfl

/-! ### 7. 性质 ④ & 账本键封闭（PO-CORE-2） -/

/-- **主定理 2（① 齐 ∧ ② 不撞 ⇒ ④ 净）**。 -/
theorem clean_of_complete_and_disjointInjective (L : Ledger) (doc : List (DocToken SurfaceKey))
    (hcomp : L.IsCompleteFor doc) (hdj : L.IsDisjointInjective doc) :
    L.IsCleanOn doc := by
  obtain ⟨hkeys, _, _, hfresh⟩ := hdj
  intro tok htok
  unfold scrub at htok
  obtain ⟨src, hsrc_mem, rfl⟩ := List.mem_map.mp htok
  cases src with
  | plain s => trivial
  | slot k =>
    have hk_in_sens : k ∈ sensitiveMentions doc := (mem_sensitiveMentions_iff doc k).mpr hsrc_mem
    have hk_in_keys : k ∈ L.keys := hcomp k hk_in_sens
    obtain ⟨u, hfwd, hu_val⟩ := fwd_exists_of_mem_keys hkeys hk_in_keys
    simp only [hfwd]
    exact ⟨hu_val, (hfresh u hu_val).1⟩

/-- **逆否推论（无条件成立：④ 净 ⇒ ① 齐）**：
    只要存在任一原文敏感写法未入账，`scrub` 必裸留真名并击穿 ④净！ -/
theorem complete_of_clean (L : Ledger) (doc : List (DocToken SurfaceKey))
    (hclean : L.IsCleanOn doc) :
    L.IsCompleteFor doc := by
  intro k hmem
  have hsrc : DocToken.slot k ∈ doc := (mem_sensitiveMentions_iff doc k).mp hmem
  have hsurf : k.surface ∈ sensitiveSurfaces doc :=
    (mem_sensitiveSurfaces_iff doc k.surface).mpr ⟨k, hsrc, rfl⟩
  cases hfwd : L.fwd k with
  | some u =>
    exact List.mem_map.mpr ⟨(k, u), mem_of_fwd_eq_some hfwd, rfl⟩
  | none =>
    have htok_in : DocToken.slot k.surface ∈ scrub L doc := by
      unfold scrub
      refine List.mem_map.mpr ⟨.slot k, hsrc, ?_⟩
      simp [hfwd]
    have hbad := hclean (.slot k.surface) htok_in
    exact False.elim (hbad.2 hsurf)

/-- 在 ②不撞 下，④净 与 ①齐 严格等价。 -/
theorem clean_iff_complete_of_disjointInjective (L : Ledger) (doc : List (DocToken SurfaceKey))
    (hdj : L.IsDisjointInjective doc) :
    L.IsCleanOn doc ↔ L.IsCompleteFor doc :=
  ⟨complete_of_clean L doc, fun hcomp => clean_of_complete_and_disjointInjective L doc hcomp hdj⟩

/-- **账本键封闭定理**：在 ①齐 ∧ ②不撞 下，脱敏稿中的每个 `.slot s` 全部封闭在 `L.vals` 内，
    且反向查账 `L.bwd s` 必然命中 `L.keys` 内的唯一原写法键（零游离键/零悬空代号）。 -/
theorem scrub_slots_closed_in_ledger (L : Ledger) (doc : List (DocToken SurfaceKey))
    (hcomp : L.IsCompleteFor doc) (hdj : L.IsDisjointInjective doc) :
    ∀ s, DocToken.slot s ∈ scrub L doc → s ∈ L.vals ∧ ∃ k ∈ L.keys, L.bwd s = some k := by
  have hclean := clean_of_complete_and_disjointInjective L doc hcomp hdj
  obtain ⟨_, hvals, _, _⟩ := hdj
  intro s hs
  have hval : s ∈ L.vals := (hclean (.slot s) hs).1
  obtain ⟨k, hbwd, hk⟩ := bwd_exists_of_mem_vals hvals hval
  exact ⟨hval, k, hk, hbwd⟩

/-- 增量记账保持 ②不撞（支撑 PO-CORE-5：按写法独立入账、机器绝不自动并槽）。 -/
theorem register_fresh_preserves_disjointInjective
    (L : Ledger) (doc : List (DocToken SurfaceKey)) (k : SurfaceKey) (u : UnknownId)
    (hdj : L.IsDisjointInjective doc)
    (hk_new : k ∉ L.keys) (hu_new : u ∉ L.vals)
    (hres : isReservedVar u = false)
    (hsurf : u ∉ sensitiveSurfaces doc) (hplain : u ∉ plainTexts doc) :
    ({ entries := (k, u) :: L.entries : Ledger }).IsDisjointInjective doc := by
  obtain ⟨hkeys, hvals, hLres, hLfresh⟩ := hdj
  refine ⟨?_, ?_, ?_, ?_⟩
  · exact List.nodup_cons.mpr ⟨hk_new, hkeys⟩
  · exact List.nodup_cons.mpr ⟨hu_new, hvals⟩
  · intro v hv
    simp only [Ledger.vals, List.map_cons, List.mem_cons] at hv
    rcases hv with rfl | hv'
    · exact hres
    · exact hLres v hv'
  · intro v hv
    simp only [Ledger.vals, List.map_cons, List.mem_cons] at hv
    rcases hv with rfl | hv'
    · exact ⟨hsurf, hplain⟩
    · exact hLfresh v hv'

end LegalAnonymizer.Spec.SingleLedger

/-! ### 8. 产出 4 §1.3 Locally Nameless 表示与闭合性定理 -/

namespace LegalAnonymizer.Spec.LedgerRepresentations

open LegalAnonymizer.Spec.SingleLedger

inductive LNDoc where
  | keepLit (s : String)
  | bvar    (slotIdx : Nat)
  | fvar    (residue : String)
  | seq     (d₁ d₂ : LNDoc)
  | rel     (tag : String) (slots : List Nat) (vals : List String)
deriving DecidableEq, Repr

def LNDoc.isClosed (ledgerLen : Nat) : LNDoc → Bool
  | .keepLit _     => true
  | .bvar i        => decide (i < ledgerLen)
  | .fvar _        => false
  | .seq d₁ d₂     => d₁.isClosed ledgerLen && d₂.isClosed ledgerLen
  | .rel _ slots _ => slots.all (fun i => decide (i < ledgerLen))

def instantiate (L : Ledger) : LNDoc → Option String
  | .keepLit s     => some s
  | .bvar i        => (L.entries[i]?).map (fun p => p.1.surface)
  | .fvar s        => some s
  | .seq d₁ d₂     => do pure ((← instantiate L d₁) ++ (← instantiate L d₂))
  | .rel t ss _    =>
      let ns := ss.filterMap (fun i => (L.entries[i]?).map (fun p => p.1.surface))
      if ns.length == ss.length then some (t ++ "(" ++ String.intercalate "," ns ++ ")") else none

def renderNominal (L : Ledger) : LNDoc → Option String
  | .keepLit s     => some s
  | .bvar i        => (L.entries[i]?).map Prod.snd
  | .fvar _        => none
  | .seq d₁ d₂     => do pure ((← renderNominal L d₁) ++ (← renderNominal L d₂))
  | .rel t ss _    =>
      let us := ss.filterMap (fun i => (L.entries[i]?).map Prod.snd)
      if us.length == ss.length then some (t ++ "(" ++ String.intercalate "," us ++ ")") else none

private theorem filterMap_length_eq_iff {α β : Type} (f : α → Option β) :
    ∀ (xs : List α), (xs.filterMap f).length = xs.length ↔ ∀ x ∈ xs, (f x).isSome = true
  | [] => by simp
  | x :: xs => by
    cases hfx : f x with
    | none =>
      simp only [List.filterMap_cons_none hfx]
      constructor
      · intro hlen
        simp only [List.length_cons] at hlen
        have hle : (xs.filterMap f).length ≤ xs.length := List.length_filterMap_le f xs
        omega
      · intro hall
        have := hall x (List.Mem.head _)
        simp [hfx] at this
    | some y =>
      simp only [List.filterMap_cons_some hfx, List.length_cons, Nat.succ.injEq]
      rw [filterMap_length_eq_iff f xs]
      constructor
      · intro h a ha
        cases ha with
        | head => simp [hfx]
        | tail _ htail => exact h a htail
      · intro h a ha
        exact h a (List.Mem.tail _ ha)

private theorem getElem?_map_isSome_iff {α β : Type} (xs : List α) (f : α → β) (i : Nat) :
    ((xs[i]?).map f).isSome = true ↔ i < xs.length := by
  by_cases hi : i < xs.length
  · simp [hi]
  · simp [hi]

/-- **LNDoc 账本键封闭充要定理**：
    `d.isClosed L.entries.length = true` 当且仅当名义渲染 `renderNominal L d` 成功（非 `none`）。
    等价地说：凡含未闭残段 `fvar` 或越界下标者，渲染门必然 fail-closed 拒签！ -/
theorem lnDoc_isClosed_iff_renderNominal_isSome (L : Ledger) :
    ∀ d : LNDoc, d.isClosed L.entries.length = true ↔ (renderNominal L d).isSome = true
  | .keepLit _ => by simp [LNDoc.isClosed, renderNominal]
  | .bvar i => by
    simp [LNDoc.isClosed, renderNominal]
  | .fvar _ => by simp [LNDoc.isClosed, renderNominal]
  | .seq d₁ d₂ => by
    simp only [LNDoc.isClosed, renderNominal, Bool.and_eq_true, bind, Option.bind]
    rw [lnDoc_isClosed_iff_renderNominal_isSome L d₁, lnDoc_isClosed_iff_renderNominal_isSome L d₂]
    cases renderNominal L d₁ <;> cases renderNominal L d₂ <;> simp
  | .rel t ss vs => by
    simp only [LNDoc.isClosed, renderNominal, List.all_eq_true, decide_eq_true_eq]
    have hiff := filterMap_length_eq_iff (fun i => (L.entries[i]?).map Prod.snd) ss
    by_cases hlen : (ss.filterMap (fun i => (L.entries[i]?).map Prod.snd)).length = ss.length
    · have hbeq : ((ss.filterMap (fun i => (L.entries[i]?).map Prod.snd)).length == ss.length) = true :=
        beq_iff_eq.mpr hlen
      rw [hbeq]
      simp only [if_true, Option.isSome_some, iff_true]
      intro i hi
      exact (getElem?_map_isSome_iff L.entries Prod.snd i).mp (hiff.mp hlen i hi)
    · have hbeq : ((ss.filterMap (fun i => (L.entries[i]?).map Prod.snd)).length == ss.length) = false :=
        beq_false_of_ne hlen
      rw [hbeq]
      simp only [if_false, Option.isSome_none, Bool.false_eq_true, iff_false]
      intro hall
      exact hlen (hiff.mpr fun i hi => (getElem?_map_isSome_iff L.entries Prod.snd i).mpr (hall i hi))

/-- **LNDoc 闭合文档必可实例化翻回原文**。 -/
theorem lnDoc_instantiate_isSome_of_isClosed (L : Ledger) :
    ∀ d : LNDoc, d.isClosed L.entries.length = true → (instantiate L d).isSome = true
  | .keepLit _, _ => by simp [instantiate]
  | .bvar i, h => by
    simp [LNDoc.isClosed] at h
    simp [instantiate, h]
  | .fvar _, h => by simp [LNDoc.isClosed] at h
  | .seq d₁ d₂, h => by
    simp only [LNDoc.isClosed, Bool.and_eq_true] at h
    have h1 := lnDoc_instantiate_isSome_of_isClosed L d₁ h.1
    have h2 := lnDoc_instantiate_isSome_of_isClosed L d₂ h.2
    simp only [instantiate, bind, Option.bind]
    cases hi1 : instantiate L d₁ <;> cases hi2 : instantiate L d₂ <;> simp [hi1, hi2] at h1 h2 ⊢
  | .rel t ss vs, h => by
    simp only [LNDoc.isClosed, List.all_eq_true, decide_eq_true_eq] at h
    have hiff := filterMap_length_eq_iff (fun i => (L.entries[i]?).map (fun p => p.1.surface)) ss
    have hlen : (ss.filterMap (fun i => (L.entries[i]?).map (fun p => p.1.surface))).length = ss.length :=
      hiff.mpr fun i hi => (getElem?_map_isSome_iff L.entries (fun p => p.1.surface) i).mpr (h i hi)
    simp [instantiate, hlen]

end LegalAnonymizer.Spec.LedgerRepresentations

/-! ### 9. 双账本隔离定理（对齐产出 4 §2.5 轴 4：本机可逆账 vs 上游“张某某”失真表） -/

namespace LegalAnonymizer.Spec.DualLedgerUpstreamAnon

open LegalAnonymizer.Spec.SingleLedger

inductive EntrySourceTag where
  | rawOriginal
  | lossySource
deriving DecidableEq, Repr

structure SeparatedAnonymizationLedgers where
  localReversible  : Ledger
  upstreamAnon     : List (String × UnknownId × EntrySourceTag)
  allUpstreamLossy : ∀ r ∈ upstreamAnon, r.2.2 = .lossySource
  disjointVals     : ∀ u ∈ localReversible.vals, u ∉ upstreamAnon.map (fun r => r.2.1)
  disjointKeys     : ∀ k ∈ localReversible.keys, k.surface ∉ upstreamAnon.map Prod.fst

def restoreSeparated (S : SeparatedAnonymizationLedgers) (u : UnknownId) :
    Option (String × EntrySourceTag) :=
  match S.localReversible.bwd u with
  | some key => some (key.surface, .rawOriginal)
  | none     => (S.upstreamAnon.find? (fun r => r.2.1 == u)).map (fun r => (r.1, r.2.2))

private theorem findUpstream_mem :
    ∀ (us : List (String × UnknownId × EntrySourceTag)) (u : UnknownId) (s : String) (t : EntrySourceTag),
      (us.find? (fun r => r.2.1 == u)).map (fun r => (r.1, r.2.2)) = some (s, t) → (s, u, t) ∈ us
  | [], _, _, _, h => by simp at h
  | (s', u', t') :: rest, u, s, t, h => by
    simp only [List.find?] at h
    by_cases hu : u' = u
    · subst hu
      simp at h
      obtain ⟨rfl, rfl⟩ := h
      exact List.Mem.head _
    · have hbeq : (u' == u) = false := beq_false_of_ne hu
      rw [hbeq] at h
      exact List.Mem.tail _ (findUpstream_mem rest u s t h)

/-- 上游已隐名条目还原时永远带 `.lossySource` 标记，绝不会冒充本机可逆真名。 -/
theorem restoreSeparated_upstream_is_lossy (S : SeparatedAnonymizationLedgers)
    (u : UnknownId) (s : String) (tag : EntrySourceTag)
    (hu_up : u ∈ S.upstreamAnon.map (fun r => r.2.1))
    (hres : restoreSeparated S u = some (s, tag)) :
    tag = .lossySource := by
  have hnot_local : u ∉ S.localReversible.vals := fun hloc => S.disjointVals u hloc hu_up
  have hbwd : S.localReversible.bwd u = none := bwd_eq_none_of_not_mem hnot_local
  unfold restoreSeparated at hres
  rw [hbwd] at hres
  have hmem := findUpstream_mem S.upstreamAnon u s tag hres
  exact S.allUpstreamLossy (s, u, tag) hmem

end LegalAnonymizer.Spec.DualLedgerUpstreamAnon

/-! ### 10. 公理审计 -/

#print axioms LegalAnonymizer.Spec.SingleLedger.counterexample_disjointInjective_not_reversible
#print axioms LegalAnonymizer.Spec.SingleLedger.surface_roundtrip_of_disjointInjective
#print axioms LegalAnonymizer.Spec.SingleLedger.reversible_iff_outside_splitTag_none
#print axioms LegalAnonymizer.Spec.SingleLedger.reversible_of_complete_and_disjointInjective
#print axioms LegalAnonymizer.Spec.SingleLedger.fwd_injective
#print axioms LegalAnonymizer.Spec.SingleLedger.bwd_injective
#print axioms LegalAnonymizer.Spec.SingleLedger.checkLedgerDisjointBool_iff
#print axioms LegalAnonymizer.Spec.SingleLedger.homonym_split_distinct_ids
#print axioms LegalAnonymizer.Spec.SingleLedger.homonym_split_roundtrip_and_render
#print axioms LegalAnonymizer.Spec.SingleLedger.homonym_without_splitTag_collapses
#print axioms LegalAnonymizer.Spec.SingleLedger.clean_of_complete_and_disjointInjective
#print axioms LegalAnonymizer.Spec.SingleLedger.complete_of_clean
#print axioms LegalAnonymizer.Spec.SingleLedger.scrub_slots_closed_in_ledger
#print axioms LegalAnonymizer.Spec.SingleLedger.register_fresh_preserves_disjointInjective
#print axioms LegalAnonymizer.Spec.LedgerRepresentations.lnDoc_isClosed_iff_renderNominal_isSome
#print axioms LegalAnonymizer.Spec.LedgerRepresentations.lnDoc_instantiate_isSome_of_isClosed
#print axioms LegalAnonymizer.Spec.DualLedgerUpstreamAnon.restoreSeparated_upstream_is_lossy
