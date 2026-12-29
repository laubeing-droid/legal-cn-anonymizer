# 数学验证套件（T1 / T2 / T3 / T4）

> 归属：`legal-cn-anonymizer工作区\数学验证\`（不碰只读数学仓 `legal-math-modeling`；2026-12-29 经业主决定随云端交接入仓，不含任何竞品品牌词）。
> 配套总答复：`../distillation/20261126_AGY答复-咨询包.md`。

## 目录结构

```
research/math-verify/
├─ README.md
├─ lean\                                      -- T2/T3/T4：Lean 4.30.0 零外部依赖独立工程
│  ├─ lean-toolchain                          -- leanprover/lean4:v4.30.0
│  ├─ lakefile.lean                           -- Lake 工程 `anon_math_verify`
│  ├─ AnonMathVerify.lean                     -- 根模块
│  ├─ AnonMathVerify\
│  │  ├─ SingleLedger.lean                    -- T2：产出 4 §1.1/§1.3 + 双账本隔离 + 四性质全部定理与精准反例（17 条主定理）
│  │  ├─ PriorityChain.lean                   -- T3：站 3 三级优先链单向性引理 + 诚实回执三档溯源（10 条主定理）
│  │  └─ DistillationBound.lean               -- T4：软标签蒸馏误差分解代数骨架 + 盲区固化下界 + ERM 预言机（8 条主定理）
│  └─ build.log                               -- `lake clean && lake build` 实测完整日志与 `#print axioms` 输出
└─ ts\                                        -- T1/§3：Node 26 原生 TypeScript 属性测试套件（零外部 npm 依赖）
   ├─ package.json
   ├─ src\
   │  ├─ single_ledger.ts                     -- 产出 4 §1.1/§1.3 + 双账本 TS 规格镜像
   │  ├─ priority_chain.ts                    -- 站 3 三级优先链 TS 仲裁器镜像
   │  └─ prng.ts                              -- 确定性种子 PRNG（Mulberry32）与属性测试器
   ├─ test\
   │  ├─ fixtures.ts                          -- 7 组纯合成法律文书夹具（含精准反例与同名拆号）
   │  ├─ ledger_properties.test.ts            -- T1：8 项夹具断言 + 10 项属性测试（每项 500 轮，共 5000 轮）
   │  └─ priority_chain.test.ts               -- §3：6 项站 3 仲裁断言（含 180 组合全真值表穷举）
   └─ test-run.log                            -- `node --test` 实测完整日志
```

## 一键复跑核实命令（供 ZCode 逐条实跑）

### 1. Lean 4 编译与公理审计（T2 / T3 / T4）

```powershell
$env:PATH = "$env:USERPROFILE\.elan\toolchains\leanprover--lean4---v4.30.0\bin;$env:PATH"
Set-Location -LiteralPath 'research/math-verify/lean/'
lake clean
lake build
```

预期：`Build completed successfully`，零 error、零 warning、全部 `#print axioms` 输出不含 `sorryAx`。

### 2. TypeScript 属性测试与断言（T1 / §3）

```powershell
Set-Location -LiteralPath 'research/math-verify/ts/'
node --test test/ledger_properties.test.ts test/priority_chain.test.ts
```

预期：24 项测试全绿（`pass 24 / fail 0`，exit code `0`），零外部依赖。
