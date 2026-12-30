# 200 条留出的逐项对照

按预先锁定的 G 编号排列。每个仓库的分数均为命中 / 误报 / 漏报，按上游变更条目累计。B 是宿主按模型所选行号还原的提案。找回和丢失均相对 C7 计算，误报按位置和字段逐一匹配。各栏按原始行号和类型记录，已确认符号和入口随附。未计分的分歧行单列。

[报告](report.md) · [输入快照](inputs.json) · [完整预测、标签与错误原因](results.json) · [评测协议](protocol.json)

| ID | 仓库 / 原始发布 | 请求 | B | C7 | C8 | 找回 | 丢失 | 消除误报 | 新增误报 | C8 漏报 | 分歧行 |
| --- | --- | --- | ---: | ---: | ---: | --- | --- | --- | --- | --- | --- |
| G001 | [mysqljs/sql-escaper](https://github.com/mysqljs/sql-escaper/releases/tag/v1.10.2) | 完成 | 3/0/0 | 0/0/3 | 1/0/2 | 7 行为 | — | — | — | 6 行为、8 行为 | — |
| G002 | [oedotme/generouted](https://github.com/oedotme/generouted/releases/tag/v1.20.3) | 完成 | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — | — | — |
| G003 | [haversnail/inquirer-date-prompt](https://github.com/haversnail/inquirer-date-prompt/releases/tag/v3.0.0) | 完成 | 1/1/0 | 0/0/1 | 0/0/1 | — | — | — | — | 16 不兼容 | — |
| G004 | [sergi/jsftp](https://github.com/sergi/jsftp/releases/tag/v2.0.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | 1 |
| G005 | [dlemstra/magick-wasm](https://github.com/dlemstra/magick-wasm/releases/tag/0.0.45) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G006 | [Hexagon/croner](https://github.com/Hexagon/croner/releases/tag/10.0.1) | 完成 | 0/1/0 | 0/1/0 | 0/1/0 | — | — | — | — | — | — |
| G007 | [ahmadnassri/har-schema](https://github.com/ahmadnassri/har-schema/releases/tag/v2.0.0) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 12 不兼容 | — |
| G008 | [vadimdemedes/ink](https://github.com/vadimdemedes/ink/releases/tag/v7.1.1) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | 1、2 |
| G009 | [davesag/mock-req-res](https://github.com/davesag/mock-req-res/releases/tag/1.2.1) | 完成 | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G010 | [ipikuka/next-mdx-remote-client](https://github.com/ipikuka/next-mdx-remote-client/releases/tag/v1.1.3) | 完成 | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G011 | [nuxt-hub/core](https://github.com/nuxt-hub/core/releases/tag/v0.10.16) | 完成 | 1/0/0 | 0/0/1 | 1/0/0 | 9 行为 | — | — | — | — | — |
| G012 | [callstack/react-native-testing-library](https://github.com/callstack/react-native-testing-library/releases/tag/v14.0.1) | 完成 | 2/0/0 | 0/0/2 | 0/0/2 | — | — | — | — | 5 行为 waitFor、6 行为 | — |
| G013 | [amilajack/eslint-plugin-compat](https://github.com/amilajack/eslint-plugin-compat/releases/tag/v7.0.2) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G014 | [drwpow/html-aria](https://github.com/drwpow/html-aria/releases/tag/v0.5.3) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 3 行为 | — |
| G015 | [artembatura/modify-source-webpack-plugin](https://github.com/artembatura/modify-source-webpack-plugin/releases/tag/v4.1.0) | 完成 | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — | — | — |
| G016 | [unovue/reka-ui](https://github.com/unovue/reka-ui/releases/tag/v2.9.5) | 完成 | 0/1/0 | 0/0/0 | 0/1/0 | — | — | — | 3 行为 | — | — |
| G017 | [taoqf/node-html-parser](https://github.com/taoqf/node-html-parser/releases/tag/v9.0.22) | 完成 | 3/0/0 | 0/0/3 | 0/0/3 | — | — | — | — | 5 行为、6 行为、7 行为 | — |
| G018 | [AlaSQL/alasql](https://github.com/AlaSQL/alasql/releases/tag/v4.20.0) | 完成 | 2/0/0 | 2/0/0 | 2/0/0 | — | — | — | — | — | — |
| G019 | [pydantic/genai-prices](https://github.com/pydantic/genai-prices/releases/tag/v0.2.3) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G020 | [tidbcloud/serverless-js](https://github.com/tidbcloud/serverless-js/releases/tag/v0.1.1) | 完成 | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G021 | [MinJieLiu/react-photo-view](https://github.com/MinJieLiu/react-photo-view/releases/tag/v1.2.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G022 | [wobsoriano/vitest-canvas-mock](https://github.com/wobsoriano/vitest-canvas-mock/releases/tag/v1.2.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G023 | [un-ts/eslint-plugin-import-x](https://github.com/un-ts/eslint-plugin-import-x/releases/tag/v4.20.2) | 完成 | 3/0/0 | 3/0/0 | 3/0/0 | — | — | — | — | — | — |
| G024 | [dmmulroy/better-result](https://github.com/dmmulroy/better-result/releases/tag/v3.0.1) | 完成 | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — | — | — |
| G025 | [danfry1/vitest-native](https://github.com/danfry1/vitest-native/releases/tag/v0.11.1) | 完成 | 1/0/0 | 1/0/0 | 0/0/1 | — | 2 行为 | — | — | 2 行为 | — |
| G026 | [lukemorales/query-key-factory](https://github.com/lukemorales/query-key-factory/releases/tag/v1.3.4) | 完成 | 0/1/1 | 0/0/1 | 0/0/1 | — | — | — | — | 3 行为 | — |
| G027 | [bsidelinger912/isomorphic-cookie](https://github.com/bsidelinger912/isomorphic-cookie/releases/tag/v1.2.4) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G028 | [pompelmi/pompelmi](https://github.com/pompelmi/pompelmi/releases/tag/v1.20.0) | 完成 | 1/1/1 | 0/0/2 | 0/0/2 | — | — | — | — | 2 行为、3 行为 | — |
| G029 | [eggjs/egg](https://github.com/eggjs/egg/releases/tag/v3.33.1) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | 2 |
| G030 | [RFS-ADRENO/zca-js](https://github.com/RFS-ADRENO/zca-js/releases/tag/v2.3.0) | 完成 | 2/0/0 | 1/0/1 | 2/0/0 | 3 行为 | — | — | — | — | 4 |
| G031 | [style-dictionary/style-dictionary](https://github.com/style-dictionary/style-dictionary/releases/tag/v5.6.1) | 完成 | 0/1/1 | 0/1/1 | 0/1/1 | — | — | — | — | 3 行为 sortByReference | — |
| G032 | [yobacca/natural-orderby](https://github.com/yobacca/natural-orderby/releases/tag/5.0.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G033 | [levz0r/gmail-tester](https://github.com/levz0r/gmail-tester/releases/tag/v2.1.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G034 | [lostpebble/generate-package-json-webpack-plugin](https://github.com/lostpebble/generate-package-json-webpack-plugin/releases/tag/2.3.0) | 完成 | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — | — | — |
| G035 | [karnthis/make-random](https://github.com/karnthis/make-random/releases/tag/v3.0.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G036 | [rhinobase/hono-rate-limiter](https://github.com/rhinobase/hono-rate-limiter/releases/tag/v0.5.3) | 完成 | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — | — | — |
| G037 | [standard-things/esm](https://github.com/standard-things/esm/releases/tag/3.2.25) | 完成 | 1/0/0 | 1/0/0 | 0/0/1 | — | 1 行为 | — | — | 1 行为 | — |
| G038 | [rnw-community/rnw-community](https://github.com/rnw-community/rnw-community/releases/tag/v3.0.5) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G039 | [comarkdown/markdown-it-comark](https://github.com/comarkdown/markdown-it-comark/releases/tag/v0.4.0) | 完成 | 1/1/0 | 0/0/1 | 0/1/1 | — | — | — | 3 行为 | 4 行为 | — |
| G040 | [codepunkt/webpack-license-plugin](https://github.com/codepunkt/webpack-license-plugin/releases/tag/v4.5.1) | 完成 | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — | — | — |
| G041 | [birdofpreyru/csurf](https://github.com/birdofpreyru/csurf/releases/tag/v1.18.2) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | 1 |
| G042 | [havsar/node-ts-cache](https://github.com/havsar/node-ts-cache/releases/tag/v3.2.0) | 完成 | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G043 | [igrlk/storybook-addon-test-codegen](https://github.com/igrlk/storybook-addon-test-codegen/releases/tag/v4.1.0) | 完成 | 1/0/0 | 1/0/0 | 0/0/1 | — | 4 行为 | — | — | 4 行为 | — |
| G044 | [benjreinhart/secure-password-utilities](https://github.com/benjreinhart/secure-password-utilities/releases/tag/v0.2.0) | 完成 | 0/1/0 | 0/1/0 | 0/0/0 | — | — | 1 行为 | — | — | — |
| G045 | [PuruVJ/neoconfetti](https://github.com/PuruVJ/neoconfetti/releases/tag/0.2.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G046 | [antithesishq/bombadil](https://github.com/antithesishq/bombadil/releases/tag/v0.7.5) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 4 行为 | — |
| G047 | [pkosiec/mongo-seeding](https://github.com/pkosiec/mongo-seeding/releases/tag/v4.0.2) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G048 | [natesilva/snowflake-promise](https://github.com/natesilva/snowflake-promise/releases/tag/v5.0.1) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | 3 |
| G049 | [bcomnes/npm-run-all2](https://github.com/bcomnes/npm-run-all2/releases/tag/v9.0.2) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | 3 |
| G050 | [devframes/devframe](https://github.com/devframes/devframe/releases/tag/v1.2.3) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G051 | [mhart/fetch-to-node](https://github.com/mhart/fetch-to-node/releases/tag/v2.1.0) | 完成 | 1/0/0 | 1/0/0 | 0/0/1 | — | 2 行为 | — | — | 2 行为 | — |
| G052 | [rharkor/caching-for-turbo](https://github.com/rharkor/caching-for-turbo/releases/tag/v2.4.1) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G053 | [OpenAPITools/openapi-generator-cli](https://github.com/OpenAPITools/openapi-generator-cli/releases/tag/v2.42.1) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 6 行为 | — |
| G054 | [pascalorg/lingo](https://github.com/pascalorg/lingo/releases/tag/v0.3.0) | 完成 | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G055 | [ota-meshi/eslint-compat-utils](https://github.com/ota-meshi/eslint-compat-utils/releases/tag/v0.6.5) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 3 行为 LegacyESLint | — |
| G056 | [pact-foundation/pact-js-core](https://github.com/pact-foundation/pact-js-core/releases/tag/v20.2.0) | 完成 | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G057 | [e18e/eslint-plugin](https://github.com/e18e/eslint-plugin/releases/tag/0.8.1) | 完成 | 2/0/0 | 2/0/0 | 2/0/0 | — | — | — | — | — | — |
| G058 | [gildas-lormeau/zip.js](https://github.com/gildas-lormeau/zip.js/releases/tag/v2.8.48) | 完成 | 0/2/3 | 0/2/3 | 0/2/3 | — | — | — | — | 3 行为 createBlobTempStream、4 行为 createOPFSTempStream、4 行为 createSyncAccessHandleTempStream | — |
| G059 | [formkit/auto-animate](https://github.com/formkit/auto-animate/releases/tag/v0.10.3) | 完成 | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — | — | — |
| G060 | [hoangvvo/next-connect](https://github.com/hoangvvo/next-connect/releases/tag/v0.12.1) | 完成 | 2/0/0 | 2/0/0 | 2/0/0 | — | — | — | — | — | — |
| G061 | [dword-design/package-name-regex](https://github.com/dword-design/package-name-regex/releases/tag/v5.0.0) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 11 不兼容 | — |
| G062 | [googlemaps/google-maps-services-js](https://github.com/googlemaps/google-maps-services-js/releases/tag/v3.4.2) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G063 | [duckdb/duckdb-wasm](https://github.com/duckdb/duckdb-wasm/releases/tag/v1.31.0) | 完成 | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G064 | [kryops/rollup-plugin-gzip](https://github.com/kryops/rollup-plugin-gzip/releases/tag/v4.2.3) | 完成 | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — | — | — |
| G065 | [starak/node-console-stamp](https://github.com/starak/node-console-stamp/releases/tag/v3.0.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G066 | [fiznool/express-mongo-sanitize](https://github.com/fiznool/express-mongo-sanitize/releases/tag/v2.2.0) | 完成 | 1/0/0 | 0/0/1 | 1/0/0 | 8 行为 | — | — | — | — | — |
| G067 | [craftzdog/react-native-buffer](https://github.com/craftzdog/react-native-buffer/releases/tag/v6.1.2) | 完成 | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G068 | [kuitos/axios-extensions](https://github.com/kuitos/axios-extensions/releases/tag/v4.0.1) | 完成 | 1/0/0 | 0/0/1 | 1/0/0 | 5 行为 | — | — | — | — | — |
| G069 | [RSeidelsohn/license-checker-rseidelsohn](https://github.com/RSeidelsohn/license-checker-rseidelsohn/releases/tag/v5.0.1) | 完成 | 0/1/0 | 0/0/0 | 0/1/0 | — | — | — | 8 行为 | — | — |
| G070 | [invertase/react-native-firebase](https://github.com/invertase/react-native-firebase/releases/tag/v26.3.2) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G071 | [framework7io/framework7](https://github.com/framework7io/framework7/releases/tag/v9.2.0) | 完成 | 3/0/0 | 1/0/2 | 0/0/3 | — | 5 行为 | — | — | 3 行为、4 行为、5 行为 | — |
| G072 | [emilkowalski/sonner](https://github.com/emilkowalski/sonner/releases/tag/v2.0.7) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G073 | [jackmoore/autosize](https://github.com/jackmoore/autosize/releases/tag/6.0.0) | 完成 | 2/0/0 | 2/0/0 | 0/0/2 | — | 1 行为、2 不兼容 | — | — | 1 行为、2 不兼容 | — |
| G074 | [xnimorz/use-debounce](https://github.com/xnimorz/use-debounce/releases/tag/10.0.6) | 完成 | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — | — | — |
| G075 | [vladshcherbin/rollup-plugin-copy](https://github.com/vladshcherbin/rollup-plugin-copy/releases/tag/3.5.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G076 | [WaniWani-AI/sdk](https://github.com/WaniWani-AI/sdk/releases/tag/v1.0.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | 2 |
| G077 | [twoslashes/twoslash](https://github.com/twoslashes/twoslash/releases/tag/v0.3.7) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G078 | [browserbase/stagehand](https://github.com/browserbase/stagehand/releases/tag/v1.13.1) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 3 行为 | — |
| G079 | [Rcomian/bunyan-rotating-file-stream](https://github.com/Rcomian/bunyan-rotating-file-stream/releases/tag/v1.6.3) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G080 | [tolgee/tolgee-js](https://github.com/tolgee/tolgee-js/releases/tag/v7.4.1) | 完成 | 1/0/0 | 0/0/1 | 1/0/0 | 6 行为 | — | — | — | — | — |
| G081 | [webdriverio/webdriverio](https://github.com/webdriverio/webdriverio/releases/tag/v9.31.8) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | 5 |
| G082 | [lukeautry/tsoa](https://github.com/lukeautry/tsoa/releases/tag/v6.4.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G083 | [darraghoriordan/eslint-plugin-nestjs-typed](https://github.com/darraghoriordan/eslint-plugin-nestjs-typed/releases/tag/v7.4.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G084 | [Kong/httpsnippet](https://github.com/Kong/httpsnippet/releases/tag/v3.0.9) | 完成 | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — | — | — |
| G085 | [x-extends/xe-utils](https://github.com/x-extends/xe-utils/releases/tag/4.2.3) | 完成 | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — | — | — |
| G086 | [Daninet/hash-wasm](https://github.com/Daninet/hash-wasm/releases/tag/v4.10.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G087 | [temporalio/sdk-typescript](https://github.com/temporalio/sdk-typescript/releases/tag/v1.21.1) | 完成 | 0/2/0 | 0/1/0 | 0/1/0 | — | — | — | — | — | — |
| G088 | [anycable/anycable-client](https://github.com/anycable/anycable-client/releases/tag/v1.1.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G089 | [mobily/ts-belt](https://github.com/mobily/ts-belt/releases/tag/v3.13.1) | 完成 | 0/1/1 | 0/0/1 | 0/0/1 | — | — | — | — | 1 行为 | — |
| G090 | [agent-sh/agnix](https://github.com/agent-sh/agnix/releases/tag/v0.60.2) | 完成 | 2/0/0 | 0/0/2 | 1/0/1 | 4 行为 | — | — | — | 3 行为 | — |
| G091 | [leo/args](https://github.com/leo/args/releases/tag/5.0.1) | 完成 | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G092 | [onefinestay/react-daterange-picker](https://github.com/onefinestay/react-daterange-picker/releases/tag/v2.0.1) | 完成 | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — | — | — |
| G093 | [rzcoder/node-rsa](https://github.com/rzcoder/node-rsa/releases/tag/0.3.0) | 完成 | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G094 | [juliangruber/balanced-match](https://github.com/juliangruber/balanced-match/releases/tag/v3.0.1) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 1 行为 | — |
| G095 | [marvinhagemeister/xhr-mocklet](https://github.com/marvinhagemeister/xhr-mocklet/releases/tag/1.2.3) | 完成 | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — | — | — |
| G096 | [infctr/eslint-plugin-typescript-sort-keys](https://github.com/infctr/eslint-plugin-typescript-sort-keys/releases/tag/v3.3.0) | 完成 | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G097 | [a8m/angular-filter](https://github.com/a8m/angular-filter/releases/tag/v0.5.1) | 完成 | 0/1/0 | 0/1/0 | 0/0/0 | — | — | 4 行为 | — | — | — |
| G098 | [nfrasser/linkifyjs](https://github.com/nfrasser/linkifyjs/releases/tag/v4.3.3) | 完成 | 3/0/0 | 1/0/2 | 1/0/2 | — | — | — | — | 3 行为、4 不兼容 | — |
| G099 | [mmig/libflac.js](https://github.com/mmig/libflac.js/releases/tag/5.1.1) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G100 | [bpmn-io/min-dash](https://github.com/bpmn-io/min-dash/releases/tag/v4.2.2) | 完成 | 1/0/1 | 1/0/1 | 1/0/1 | — | — | — | — | 5 行为 findIndex | — |
| G101 | [xojs/eslint-config-xo](https://github.com/xojs/eslint-config-xo/releases/tag/v6.0.1) | 完成 | 1/0/0 | 0/0/1 | 1/0/0 | 1 行为 | — | — | — | — | — |
| G102 | [Hazyzh/jest-html-reporters](https://github.com/Hazyzh/jest-html-reporters/releases/tag/v3.1.7) | 完成 | 1/0/0 | 1/0/0 | 0/0/1 | — | 2 行为 | — | — | 2 行为 | — |
| G103 | [uber/react-digraph](https://github.com/uber/react-digraph/releases/tag/v8.1.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G104 | [yume-chan/ya-webadb](https://github.com/yume-chan/ya-webadb/releases/tag/v2.6.1) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | 5 |
| G105 | [olup/zenstack-trpc](https://github.com/olup/zenstack-trpc/releases/tag/v0.3.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G106 | [heineiuo/isomorphic-ws](https://github.com/heineiuo/isomorphic-ws/releases/tag/v5.0.0) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 3 不兼容 | — |
| G107 | [dmtrKovalenko/date-io](https://github.com/dmtrKovalenko/date-io/releases/tag/v3.2.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G108 | [aduth/memize](https://github.com/aduth/memize/releases/tag/2.1.1) | 完成 | 1/0/0 | 0/0/1 | 1/0/0 | 1 行为 | — | — | — | — | — |
| G109 | [mhr3/unzip-stream](https://github.com/mhr3/unzip-stream/releases/tag/v0.4.0) | 完成 | 3/0/0 | 2/0/1 | 2/0/1 | — | — | — | — | 3 行为 | — |
| G110 | [Yqnn/node-readdir-glob](https://github.com/Yqnn/node-readdir-glob/releases/tag/v3.0.0) | 完成 | 0/2/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G111 | [hustcc/jest-canvas-mock](https://github.com/hustcc/jest-canvas-mock/releases/tag/v2.5.0) | 完成 | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — | — | — |
| G112 | [standard-schema/standard-schema](https://github.com/standard-schema/standard-schema/releases/tag/v1.1.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G113 | [hasezoey/new-find-package-json](https://github.com/hasezoey/new-find-package-json/releases/tag/v2.0.0) | 完成 | 1/1/0 | 0/0/1 | 0/0/1 | — | — | — | — | 6 不兼容 | — |
| G114 | [vbuch/node-signpdf](https://github.com/vbuch/node-signpdf/releases/tag/v4.1.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | 3 |
| G115 | [msrose/babel-plugin-transform-amd-to-commonjs](https://github.com/msrose/babel-plugin-transform-amd-to-commonjs/releases/tag/v1.6.0) | 完成 | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G116 | [magicismight/react-native-root-toast](https://github.com/magicismight/react-native-root-toast/releases/tag/v4.0.0) | 完成 | 2/1/0 | 1/0/1 | 1/0/1 | — | — | — | — | 3 移除 | — |
| G117 | [duhu2000/dsh-mcp-connector](https://github.com/duhu2000/dsh-mcp-connector/releases/tag/v0.2.124) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G118 | [trapcodeio/vite-plugin-ejs](https://github.com/trapcodeio/vite-plugin-ejs/releases/tag/v1.7.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G119 | [nevware21/ts-utils](https://github.com/nevware21/ts-utils/releases/tag/0.12.5) | 完成 | 0/1/0 | 0/0/0 | 0/1/0 | — | — | — | 9 行为 | — | — |
| G120 | [bradoyler/route-cache](https://github.com/bradoyler/route-cache/releases/tag/v0.1.2) | 完成 | 1/0/0 | 1/0/0 | 0/0/1 | — | 1 行为 | — | — | 1 行为 | — |
| G121 | [realm/realm-js](https://github.com/realm/realm-js/releases/tag/v12.13.1) | 完成 | 1/0/0 | 1/0/0 | 0/0/1 | — | 2 行为 | — | — | 2 行为 | — |
| G122 | [electron-vite/vite-plugin-electron](https://github.com/electron-vite/vite-plugin-electron/releases/tag/v1.1.2) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 3 不兼容 | — |
| G123 | [piotrwitek/utility-types](https://github.com/piotrwitek/utility-types/releases/tag/v3.10.0) | 完成 | 0/4/1 | 0/0/1 | 0/0/1 | — | — | — | — | 2 行为 | — |
| G124 | [richardtallent/vite-plugin-singlefile](https://github.com/richardtallent/vite-plugin-singlefile/releases/tag/v2.3.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G125 | [ericnorris/striptags](https://github.com/ericnorris/striptags/releases/tag/v3.1.1) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G126 | [leo-buneev/eslint-plugin-sort-keys-fix](https://github.com/leo-buneev/eslint-plugin-sort-keys-fix/releases/tag/v1.1.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G127 | [alexeyten/qr-image](https://github.com/alexeyten/qr-image/releases/tag/v3.2.0) | 完成 | 1/1/0 | 1/0/0 | 1/1/0 | — | — | — | 1 行为 | — | — |
| G128 | [CodeGenieApp/serverless-express](https://github.com/CodeGenieApp/serverless-express/releases/tag/v4.17.1) | 完成 | 1/0/0 | 0/0/1 | 1/0/0 | 6 行为 | — | — | — | — | — |
| G129 | [alexbrazier/react-native-network-logger](https://github.com/alexbrazier/react-native-network-logger/releases/tag/v3.0.0) | 完成 | 1/0/0 | 0/0/1 | 1/0/0 | 6 行为 | — | — | — | — | — |
| G130 | [bae-sh/tiptap-extension-resize-image](https://github.com/bae-sh/tiptap-extension-resize-image/releases/tag/v1.3.3) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G131 | [mdn/data](https://github.com/mdn/data/releases/tag/v2.38.1) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 6 行为 | — |
| G132 | [sh33dafi/jest-sonar](https://github.com/sh33dafi/jest-sonar/releases/tag/v0.2.16) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G133 | [darkroomengineering/lenis](https://github.com/darkroomengineering/lenis/releases/tag/v1.3.29) | 完成 | 2/0/0 | 0/0/2 | 0/0/2 | — | — | — | — | 2 行为、3 行为 | 1 |
| G134 | [AppThreat/node-sqlite3](https://github.com/AppThreat/node-sqlite3/releases/tag/v9.1.0) | 完成 | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G135 | [rcruzper/express-actuator](https://github.com/rcruzper/express-actuator/releases/tag/v1.6.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G136 | [dominictobias/react-image-crop](https://github.com/dominictobias/react-image-crop/releases/tag/11.1.2) | 完成 | 0/1/0 | 0/0/0 | 0/1/0 | — | — | — | 3 行为 | — | — |
| G137 | [que-etc/resize-observer-polyfill](https://github.com/que-etc/resize-observer-polyfill/releases/tag/1.4.2) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 1 行为 | — |
| G138 | [buschtoens/ember-link](https://github.com/buschtoens/ember-link/releases/tag/v2.1.0) | 完成 | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G139 | [jpkleemans/vite-svg-loader](https://github.com/jpkleemans/vite-svg-loader/releases/tag/5.1.0) | 完成 | 0/1/0 | 0/1/0 | 0/0/0 | — | — | 2 行为 | — | — | — |
| G140 | [vimeo/player.js](https://github.com/vimeo/player.js/releases/tag/v2.30.4) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G141 | [BrightspaceUI/intl](https://github.com/BrightspaceUI/intl/releases/tag/v3.56.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G142 | [QuiiBz/sherif](https://github.com/QuiiBz/sherif/releases/tag/v1.13.0) | 完成 | 1/0/1 | 1/0/1 | 1/0/1 | — | — | — | — | 2 行为 | — |
| G143 | [sveltinio/ts-utils](https://github.com/sveltinio/ts-utils/releases/tag/v0.5.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G144 | [ihordiachenko/eslint-plugin-chai-friendly](https://github.com/ihordiachenko/eslint-plugin-chai-friendly/releases/tag/v1.2.1) | 完成 | 2/0/0 | 2/0/0 | 2/0/0 | — | — | — | — | — | — |
| G145 | [activeguild/vite-plugin-sass-dts](https://github.com/activeguild/vite-plugin-sass-dts/releases/tag/v1.3.35) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 1 行为 | — |
| G146 | [datastax/astra-db-ts](https://github.com/datastax/astra-db-ts/releases/tag/v2.3.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G147 | [gsantiago/subtitle.js](https://github.com/gsantiago/subtitle.js/releases/tag/v4.1.2) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | 1 |
| G148 | [puzpuzpuz/cls-rtracer](https://github.com/puzpuzpuz/cls-rtracer/releases/tag/3.0.0) | 完成 | 2/0/0 | 1/0/1 | 1/0/1 | — | — | — | — | 2 不兼容 | — |
| G149 | [Download/ulog](https://github.com/Download/ulog/releases/tag/1.1.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G150 | [nathanreyes/v-calendar](https://github.com/nathanreyes/v-calendar/releases/tag/v3.1.2) | 完成 | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — | — | — |
| G151 | [oculus42/short-uuid](https://github.com/oculus42/short-uuid/releases/tag/v6.0.3) | 完成 | 0/1/0 | 0/1/0 | 0/1/0 | — | — | — | — | — | — |
| G152 | [watson/ci-info](https://github.com/watson/ci-info/releases/tag/v4.4.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G153 | [fullstack-build/tslog](https://github.com/fullstack-build/tslog/releases/tag/v5.4.0) | 完成 | 1/0/0 | 1/0/0 | 0/0/1 | — | 3 行为 | — | — | 3 行为 | — |
| G154 | [Aeolun/react-diff-viewer-continued](https://github.com/Aeolun/react-diff-viewer-continued/releases/tag/v4.4.0) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 7 行为 | — |
| G155 | [Bunlong/react-papaparse](https://github.com/Bunlong/react-papaparse/releases/tag/v4.4.0) | 完成 | 1/2/0 | 0/0/1 | 0/0/1 | — | — | — | — | 4 行为 | — |
| G156 | [pnp/sp-dev-fx-controls-react](https://github.com/pnp/sp-dev-fx-controls-react/releases/tag/v3.18.1) | 完成 | 0/1/1 | 0/0/1 | 0/0/1 | — | — | — | — | 3 行为 | — |
| G157 | [help-me-mom/ng-mocks](https://github.com/help-me-mom/ng-mocks/releases/tag/v14.18.7) | 完成 | 2/0/0 | 0/0/2 | 2/0/0 | 5 行为、6 行为 | — | — | — | — | — |
| G158 | [ArnaudBarre/eslint-plugin-react-refresh](https://github.com/ArnaudBarre/eslint-plugin-react-refresh/releases/tag/v0.5.8) | 完成 | 0/1/0 | 0/1/0 | 0/1/0 | — | — | — | — | — | — |
| G159 | [dan-lee/timescape](https://github.com/dan-lee/timescape/releases/tag/v0.2.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G160 | [geotiffjs/geotiff.js](https://github.com/geotiffjs/geotiff.js/releases/tag/v3.0.5) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 3 行为 | — |
| G161 | [tkoenig89/express-static-gzip](https://github.com/tkoenig89/express-static-gzip/releases/tag/v2.1.2) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G162 | [astahmer/openapi-zod-client](https://github.com/astahmer/openapi-zod-client/releases/tag/v1.4.18) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G163 | [alexcorvi/heic2any](https://github.com/alexcorvi/heic2any/releases/tag/0.0.4) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G164 | [zazuko/rdf-validate-shacl](https://github.com/zazuko/rdf-validate-shacl/releases/tag/v0.6.5) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 3 行为 | — |
| G165 | [alexgorbatchev/gulp-print](https://github.com/alexgorbatchev/gulp-print/releases/tag/v4.0.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G166 | [michelonsouza/encrypt-storage](https://github.com/michelonsouza/encrypt-storage/releases/tag/3.0.4) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G167 | [octet-stream/form-data](https://github.com/octet-stream/form-data/releases/tag/v6.0.3) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G168 | [koblas/stdnum-js](https://github.com/koblas/stdnum-js/releases/tag/v1.17.5) | 完成 | 0/1/1 | 0/0/1 | 0/1/1 | — | — | — | 6 行为 | 6 行为 format | — |
| G169 | [nonzzz/vite-bundle-analyzer](https://github.com/nonzzz/vite-bundle-analyzer/releases/tag/v1.3.9) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 1 行为 | — |
| G170 | [Miyaneee/rollup-plugin-json5](https://github.com/Miyaneee/rollup-plugin-json5/releases/tag/v1.2.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G171 | [DevExpress/testcafe](https://github.com/DevExpress/testcafe/releases/tag/v3.7.8) | 完成 | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — | — | — |
| G172 | [Foliotek/Croppie](https://github.com/Foliotek/Croppie/releases/tag/v2.6.4) | 完成 | 0/1/0 | 0/1/0 | 0/1/0 | — | — | — | — | — | — |
| G173 | [uNmAnNeR/imaskjs](https://github.com/uNmAnNeR/imaskjs/releases/tag/v7.6.1) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G174 | [bokub/gradient-string](https://github.com/bokub/gradient-string/releases/tag/2.0.0) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 1 不兼容 | — |
| G175 | [lquixada/cross-fetch](https://github.com/lquixada/cross-fetch/releases/tag/v3.2.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G176 | [willmcpo/body-scroll-lock](https://github.com/willmcpo/body-scroll-lock/releases/tag/v3.1.3) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 2 行为 | — |
| G177 | [skriptfabrik/elements-cli](https://github.com/skriptfabrik/elements-cli/releases/tag/0.5.26) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G178 | [stacktracejs/error-stack-parser](https://github.com/stacktracejs/error-stack-parser/releases/tag/v2.1.4) | 完成 | 0/1/0 | 0/1/0 | 0/0/0 | — | — | 2 行为 | — | — | — |
| G179 | [lenchv/jks-js](https://github.com/lenchv/jks-js/releases/tag/v1.1.7) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | 2 |
| G180 | [theisel/astro-portabletext](https://github.com/theisel/astro-portabletext/releases/tag/v0.2.0) | 完成 | 0/1/1 | 0/0/1 | 0/0/1 | — | — | — | — | 2 不兼容 | — |
| G181 | [creativetimofficial/material-tailwind](https://github.com/creativetimofficial/material-tailwind/releases/tag/1.0.3) | 完成 | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — | — | — |
| G182 | [frux/csp](https://github.com/frux/csp/releases/tag/v6.4.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G183 | [Rel1cx/eslint-react](https://github.com/Rel1cx/eslint-react/releases/tag/v5.30.9) | 完成 | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — | — | — |
| G184 | [gaearon/react-hot-loader](https://github.com/gaearon/react-hot-loader/releases/tag/v4.13.0) | 完成 | 2/1/0 | 0/0/2 | 0/0/2 | — | — | — | — | 3 行为、4 行为 | — |
| G185 | [LinkupPlatform/linkup-js-sdk](https://github.com/LinkupPlatform/linkup-js-sdk/releases/tag/v3.8.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G186 | [salesforce/eslint-plugin-lwc](https://github.com/salesforce/eslint-plugin-lwc/releases/tag/v3.2.0) | 完成 | 1/0/0 | 0/0/1 | 1/0/0 | 3 行为 | — | — | — | — | — |
| G187 | [pushtell/react-bootstrap-date-picker](https://github.com/pushtell/react-bootstrap-date-picker/releases/tag/3.8.0) | 完成 | 1/0/0 | 0/0/1 | 1/0/0 | 1 行为 | — | — | — | — | — |
| G188 | [18F/us-federal-holidays](https://github.com/18F/us-federal-holidays/releases/tag/v4.0.0) | 完成 | 3/0/0 | 3/0/0 | 3/0/0 | — | — | — | — | — | — |
| G189 | [aashari/mcp-server-atlassian-jira](https://github.com/aashari/mcp-server-atlassian-jira/releases/tag/v3.3.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G190 | [zemirco/json2csv](https://github.com/zemirco/json2csv/releases/tag/v3.7.1) | 完成 | 1/0/1 | 1/0/1 | 1/0/1 | — | — | — | — | 3 行为 | — |
| G191 | [bpampuch/pdfmake](https://github.com/bpampuch/pdfmake/releases/tag/0.3.12) | 完成 | 1/1/0 | 1/0/0 | 1/0/0 | — | — | — | — | — | — |
| G192 | [coreui/coreui](https://github.com/coreui/coreui/releases/tag/v5.8.0) | 完成 | 0/1/1 | 0/0/1 | 0/0/1 | — | — | — | — | 3 行为 | — |
| G193 | [naver/egjs-imready](https://github.com/naver/egjs-imready/releases/tag/1.4.1) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G194 | [KyleRoss/node-lambda-log](https://github.com/KyleRoss/node-lambda-log/releases/tag/v3.0.2) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 6 行为 | — |
| G195 | [souvikinator/notion-to-md](https://github.com/souvikinator/notion-to-md/releases/tag/v3.1.1) | 完成 | 2/1/1 | 2/0/1 | 2/1/1 | — | — | — | 2 行为 | 2 行为 CustomTransformer | — |
| G196 | [JesusTheHun/storybook-addon-remix-react-router](https://github.com/JesusTheHun/storybook-addon-remix-react-router/releases/tag/v7.0.1) | 完成 | 4/0/0 | 3/0/1 | 3/0/1 | — | — | — | — | 7 行为 | — |
| G197 | [itaymendel/oxlint-plugin-complexity](https://github.com/itaymendel/oxlint-plugin-complexity/releases/tag/v4.2.0) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 4 行为 | — |
| G198 | [delvedor/hpagent](https://github.com/delvedor/hpagent/releases/tag/v1.2.0) | 完成 | 1/0/0 | 0/0/1 | 0/0/1 | — | — | — | — | 3 行为 | — |
| G199 | [numandev1/react-native-compressor](https://github.com/numandev1/react-native-compressor/releases/tag/v2.0.6) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
| G200 | [ModyQyW/vite-plugin-stylelint](https://github.com/ModyQyW/vite-plugin-stylelint/releases/tag/v6.4.0) | 完成 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — | — | — |
