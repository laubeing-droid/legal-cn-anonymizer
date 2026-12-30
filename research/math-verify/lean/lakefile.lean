import Lake
open Lake DSL

package «anon_math_verify» where
  version := v!"0.1.0"

@[default_target]
lean_lib «AnonMathVerify» where
  roots := #[`AnonMathVerify]
