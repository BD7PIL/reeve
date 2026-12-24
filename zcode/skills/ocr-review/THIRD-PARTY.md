# 第三方内容声明（ZCode `ocr-review` skill）

本 skill 的规则资料来自 [alibaba/open-code-review](https://github.com/alibaba/open-code-review)：

- tag **v1.13.8**，commit `4236c871fe8130aa840a2a1c0922f469e87e0416`
- 许可 **Apache-2.0**（`Copyright 2026 Alibaba`），原文见本目录 `LICENSE`
- 上游 NOTICE：已核实 v1.13.8 根目录没有 `NOTICE` / `NOTICE.md`（只有 `LICENSE`）
- 引入方式：**原样副本**，位于 `references/`，共 **64 份**，逐份 sha256 见
  `references/SHA256SUMS`（与 REEVE 包内的 `skills/review/UPSTREAM.sha256` 逐字节相同）

| # | 文件 |
|---|---|
| 1 | `references/arkts.md` |
| 2 | `references/astro.md` |
| 3 | `references/bicep.md` |
| 4 | `references/build_gradle.md` |
| 5 | `references/c.md` |
| 6 | `references/capnp.md` |
| 7 | `references/cargo_toml.md` |
| 8 | `references/clojure.md` |
| 9 | `references/composer_json.md` |
| 10 | `references/cpp.md` |
| 11 | `references/csharp.md` |
| 12 | `references/default.md` |
| 13 | `references/ejs_liquid_njk.md` |
| 14 | `references/elm.md` |
| 15 | `references/erb.md` |
| 16 | `references/freemarker.md` |
| 17 | `references/fsharp.md` |
| 18 | `references/github_config.md` |
| 19 | `references/github_workflows.md` |
| 20 | `references/go.md` |
| 21 | `references/graphql.md` |
| 22 | `references/haml_slim.md` |
| 23 | `references/handlebars_mustache.md` |
| 24 | `references/haskell.md` |
| 25 | `references/java.md` |
| 26 | `references/jinja.md` |
| 27 | `references/json.md` |
| 28 | `references/jsonnet.md` |
| 29 | `references/julia.md` |
| 30 | `references/kotlin.md` |
| 31 | `references/mapper_dao_xml.md` |
| 32 | `references/matlab.md` |
| 33 | `references/nim.md` |
| 34 | `references/nix.md` |
| 35 | `references/nushell.md` |
| 36 | `references/objc.md` |
| 37 | `references/ocaml.md` |
| 38 | `references/package_json.md` |
| 39 | `references/php.md` |
| 40 | `references/po.md` |
| 41 | `references/pom_xml.md` |
| 42 | `references/pot.md` |
| 43 | `references/powershell.md` |
| 44 | `references/prisma.md` |
| 45 | `references/properties.md` |
| 46 | `references/protobuf.md` |
| 47 | `references/pug.md` |
| 48 | `references/python.md` |
| 49 | `references/r.md` |
| 50 | `references/rego.md` |
| 51 | `references/rust.md` |
| 52 | `references/scala.md` |
| 53 | `references/shader.md` |
| 54 | `references/solidity.md` |
| 55 | `references/starlark.md` |
| 56 | `references/swift.md` |
| 57 | `references/terraform.md` |
| 58 | `references/thrift.md` |
| 59 | `references/ts_js_tsx_jsx.md` |
| 60 | `references/verilog.md` |
| 61 | `references/vhdl.md` |
| 62 | `references/vyper.md` |
| 63 | `references/yaml.md` |
| 64 | `references/zig.md` |

## 自写部分（MIT，不属于上游）

- `SKILL.md` —— 五维说明、映射表、输出契约、多轮与误报过滤、工具与安全边界。
  只从上游 `internal/model/review.go` 取了 `Category` / `Severity` 枚举。
- `references/SHA256SUMS` 的清单本身是自写的；被它列出的 64 份是上游副本。

## 升级路径

上游升级时：先更新 REEVE 包的 `plugin/skills/review/`（它有一套门禁），
再把 64 份 + `UPSTREAM.sha256` 复制到本目录的 `references/`（`SHA256SUMS` 与之同名同内容）。
两处必须保持一致——校验命令：

```bash
# 在 reeve 仓库根目录执行
diff plugin/skills/review/UPSTREAM.sha256 zcode/skills/ocr-review/references/SHA256SUMS
```

`scripts/check-zcode-pack.mjs` 会逐份比对两处 rubric 的 sha256，漂移即红。
