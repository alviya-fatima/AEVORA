# Blood sample

[Blood](https://github.com/anomalyco/blood) is a young, fast, MIT-licensed
language with refinement types, explicit effects, and a built-in test runner.
`aevora.blood` is a tiny, self-contained sample that mirrors AEVORA's bare CLI
routing and gateway health checks. It is optional infrastructure - the AEVORA
Python package and desktop app do not depend on Blood, and the compiler is not
bundled or downloaded by the installers.

Blood is pre-alpha and its cryptography/TLS pieces have not been audited. Do
not put secrets, wallet keys, or production trust decisions in this sample.

## Run it

Install a Blood release from <https://github.com/anomalyco/blood/releases>, then
either put `blood` on `PATH` or set `BLOOD_EXE` to the executable and run from
`infra/blood`:

```powershell
.\run.ps1                        # check + test (VM) + lint
.\run.ps1 -Action test -TestEngine native
.\run.ps1 -Action run            # needs Clang 16+ and Windows SDK/MSVC
```

```sh
cd infra/blood
blood check
blood test --engine vm
blood lint
blood run                        # needs Clang 16+ and a C toolchain
```

`blood test --engine vm` runs the tests without Clang; `blood run` builds and
executes `main` natively and therefore needs Clang 16+ plus the platform C
toolchain. The sample was verified against Blood `0.0.28` (`#905363dd`).

## Layout

- `package.blood` - minimal package manifest (`aevora.main` entry).
- `aevora.blood` - enum, struct, pure functions, `main`, and unit tests.
- `run.ps1` - Windows runner that finds `blood` via `BLOOD_EXE`, `PATH`, or
  common install folders.

Blood is (c) its contributors under the MIT License; see the upstream
repository for details.
