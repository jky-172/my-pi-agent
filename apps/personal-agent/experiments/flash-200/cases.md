# 200 条上游发布逐项核查

每组三个数依次为正确、误报、漏报。B 是模型选行并还原原文后的提案，C6 与 C7 用同一响应。目标和待核实列来自推理前的两份预标注。无共识目标可能表示发布为纯负例，或所有候选均待核实。诊断列来自宿主检查或响应失败记录，不能直接当作误拒计数。

原始证据见[输入快照](inputs.json)，标签依据见[审阅 A](review-a.txt)和[审阅 B](review-b.txt)，字段及计分明细见[完整结果](results.json)。链接指向各项目发布页。

| 样本 | 包与版本 | 共识目标 | 待核实行 | B | C6 | C7 | C7 诊断 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| H001 | [class-validator 0.14.3](https://github.com/typestack/class-validator/releases/tag/v0.14.3) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H002 | [tsx 4.23.14](https://github.com/privatenumber/tsx/releases/tag/v4.23.14) | L6 behavior `tsImport` | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H003 | [lowlight 3.3.0](https://github.com/wooorm/lowlight/releases/tag/3.3.0) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H004 | [@xmldom/xmldom 0.8.11](https://github.com/xmldom/xmldom/releases/tag/0.8.11) | L5 behavior | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H005 | [class-variance-authority 0.7.1](https://github.com/joe-bell/cva/releases/tag/v0.7.1) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H006 | [concurrently 10.0.7](https://github.com/open-cli-tools/concurrently/releases/tag/v10.0.7) | L2 behavior、L3 behavior、L4 behavior、L5 behavior | — | 4 / 0 / 0 | 4 / 0 / 0 | 4 / 0 / 0 | — |
| H007 | [eslint-plugin-n 18.5.0](https://github.com/eslint-community/eslint-plugin-n/releases/tag/v18.5.0) | L11 behavior、L12 behavior | — | 2 / 0 / 0 | 0 / 0 / 2 | 0 / 0 / 2 | unverified_change |
| H008 | [ulid 3.0.1](https://github.com/ulid/javascript/releases/tag/v3.0.1) | — | — | 0 / 1 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | unverified_change |
| H009 | [stylelint 17.16.0](https://github.com/stylelint/stylelint/releases/tag/17.16.0) | L3 behavior、L4 behavior | — | 2 / 0 / 0 | 2 / 0 / 0 | 2 / 0 / 0 | — |
| H010 | [@semantic-release/github 12.0.11](https://github.com/semantic-release/github/releases/tag/v12.0.11) | L5 behavior、L7 behavior | — | 2 / 1 / 0 | 2 / 0 / 0 | 2 / 0 / 0 | unverified_change |
| H011 | [nitropack 2.13.3](https://github.com/nitrojs/nitro/releases/tag/v2.13.3) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H012 | [@authzed/authzed-node 1.6.1](https://github.com/authzed/authzed-node/releases/tag/v1.6.1) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H013 | [unified 11.0.5](https://github.com/unifiedjs/unified/releases/tag/11.0.5) | L3 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H014 | [mjml 5.2.2](https://github.com/mjmlio/mjml/releases/tag/v5.2.2) | L4 behavior、L5 behavior | — | 2 / 0 / 0 | 0 / 0 / 2 | 0 / 0 / 2 | unverified_change |
| H015 | [globals 17.12.0](https://github.com/sindresorhus/globals/releases/tag/v17.12.0) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H016 | [@planetscale/database 2.0.0](https://github.com/planetscale/database-js/releases/tag/v2.0.0) | L2 removal、L3 breaking | — | 2 / 0 / 0 | 0 / 0 / 2 | 0 / 0 / 2 | unverified_change |
| H017 | [pixi.js 7.4.3](https://github.com/pixijs/pixijs/releases/tag/v7.4.3) | L2 behavior | L4 | 0 / 0 / 1 | 0 / 0 / 1 | 0 / 0 / 1 | timeout |
| H018 | [@tabler/icons-react 3.41.1](https://github.com/tabler/tabler-icons/releases/tag/v3.41.1) | — | L1 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H019 | [node-schedule 2.1.2](https://github.com/node-schedule/node-schedule/releases/tag/v2.1.2) | L3 behavior `gracefulShutdown` | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H020 | [@octokit/types 19.0.0](https://github.com/octokit/types.ts/releases/tag/v19.0.0) | L9 removal、L10 removal | — | 2 / 0 / 0 | 0 / 0 / 2 | 0 / 0 / 2 | unverified_change, omitted_change |
| H021 | [victory 38.2.0](https://github.com/FormidableLabs/victory/releases/tag/v38.2.0) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H022 | [ajv-cli 5.0.0](https://github.com/ajv-validator/ajv-cli/releases/tag/v5.0.0) | — | — | 0 / 1 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | unverified_change |
| H023 | [papaparse 5.7.0](https://github.com/mholt/PapaParse/releases/tag/5.7.0) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H024 | [@nestjs/jwt 12.0.2](https://github.com/nestjs/jwt/releases/tag/12.0.2) | — | — | 0 / 1 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | unverified_change |
| H025 | [magic-string 1.4.3](https://github.com/Rich-Harris/magic-string/releases/tag/v1.4.3) | L3 behavior、L4 behavior | — | 2 / 0 / 0 | 0 / 0 / 2 | 0 / 0 / 2 | unverified_change |
| H026 | [remeda 2.62.4](https://github.com/remeda/remeda/releases/tag/v2.62.4) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H027 | [lightningcss 1.30.1](https://github.com/parcel-bundler/lightningcss/releases/tag/v1.30.1) | L1 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H028 | [@supabase/supabase-js 2.119.2](https://github.com/supabase/supabase-js/releases/tag/v2.119.2) | L5 behavior | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H029 | [fdir 6.4.6](https://github.com/thecodrr/fdir/releases/tag/v6.4.6) | L2 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H030 | [next-intl 4.15.1](https://github.com/amannn/next-intl/releases/tag/v4.15.1) | L3 behavior | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H031 | [fuse.js 7.4.2](https://github.com/krisk/Fuse/releases/tag/v7.4.2) | L3 behavior | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change, omitted_change |
| H032 | [picocolors 1.1.1](https://github.com/alexeyraspopov/picocolors/releases/tag/v1.1.1) | L4 behavior | — | 1 / 2 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H033 | [tinyglobby 0.2.12](https://github.com/SuperchupuDev/tinyglobby/releases/tag/0.2.12) | L3 behavior、L7 behavior | — | 2 / 0 / 0 | 2 / 0 / 0 | 2 / 0 / 0 | — |
| H034 | [storybook 11.0.1](https://github.com/storybookjs/storybook/releases/tag/v11.0.1) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H035 | [@sentry/node 8.55.2](https://github.com/getsentry/sentry-javascript/releases/tag/8.55.2) | — | — | 0 / 1 / 0 | 0 / 1 / 0 | 0 / 1 / 0 | — |
| H036 | [picomatch 4.0.7](https://github.com/micromatch/picomatch/releases/tag/4.0.7) | L2 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H037 | [send 1.1.0](https://github.com/pillarjs/send/releases/tag/1.1.0) | L2 behavior、L3 breaking、L4 behavior | — | 3 / 0 / 0 | 0 / 0 / 3 | 0 / 0 / 3 | unverified_change |
| H038 | [json-schema-to-ts 3.1.1](https://github.com/ThomasAribart/json-schema-to-ts/releases/tag/v3.1.1) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H039 | [pino-http 10.3.0](https://github.com/pinojs/pino-http/releases/tag/v10.3.0) | — | — | 0 / 1 / 0 | 0 / 1 / 0 | 0 / 1 / 0 | — |
| H040 | [serve 14.2.7](https://github.com/vercel/serve/releases/tag/v14.2.7) | L4 behavior | — | 1 / 1 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H041 | [react-window 2.5.6](https://github.com/bvaughn/react-window/releases/tag/2.5.6) | L1 behavior `Grid`、L1 behavior `useVirtualizer`、L2 behavior `Grid`、L2 behavior `useVirtualizer` | — | 4 / 0 / 0 | 0 / 0 / 4 | 0 / 0 / 4 | unverified_change |
| H042 | [rbush 4.0.1](https://github.com/mourner/rbush/releases/tag/v4.0.1) | L1 behavior | — | 1 / 1 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | unverified_change |
| H043 | [@fastify/websocket 11.3.8](https://github.com/fastify/fastify-websocket/releases/tag/v11.3.8) | L2 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H044 | [redoc 2.5.0](https://github.com/Redocly/redoc/releases/tag/v2.5.0) | — | — | 0 / 1 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | unverified_change |
| H045 | [reveal.js 6.0.1](https://github.com/hakimel/reveal.js/releases/tag/6.0.1) | L3 removal、L4 behavior | — | 1 / 1 / 1 | 1 / 0 / 1 | 1 / 0 / 1 | unverified_change |
| H046 | [@vueuse/core 13.0.0](https://github.com/vueuse/vueuse/releases/tag/v13.0.0) | L3 breaking | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H047 | [primereact 10.8.2](https://github.com/primefaces/primereact/releases/tag/10.8.2) | L3 behavior、L4 behavior | — | 1 / 1 / 1 | 1 / 0 / 1 | 1 / 0 / 1 | unverified_change |
| H048 | [react-pdf 10.4.1](https://github.com/wojtekmaj/react-pdf/releases/tag/v10.4.1) | L3 behavior | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H049 | [npm-package-arg 13.0.1](https://github.com/npm/npm-package-arg/releases/tag/v13.0.1) | L3 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H050 | [bowser 2.14.1](https://github.com/bowser-js/bowser/releases/tag/v2.14.1) | — | — | 0 / 1 / 0 | 0 / 1 / 0 | 0 / 1 / 0 | — |
| H051 | [react-dropzone 20.2.3](https://github.com/react-dropzone/react-dropzone/releases/tag/v20.2.3) | L6 behavior | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H052 | [bluebird 3.7.2](https://github.com/petkaantonov/bluebird/releases/tag/v3.7.2) | L3 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H053 | [react-datepicker 8.7.0](https://github.com/Hacker0x01/react-datepicker/releases/tag/v8.7.0) | — | — | 0 / 1 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | unverified_change |
| H054 | [express-session 1.17.1](https://github.com/expressjs/session/releases/tag/v1.17.1) | L1 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H055 | [pg-promise 12.9.0](https://github.com/vitaly-t/pg-promise/releases/tag/12.9.0) | — | — | 0 / 1 / 0 | 0 / 1 / 0 | 0 / 1 / 0 | — |
| H056 | [pg-boss 12.42.1](https://github.com/timgit/pg-boss/releases/tag/12.42.1) | L3 behavior、L5 behavior | — | 2 / 0 / 0 | 1 / 0 / 1 | 1 / 0 / 1 | unverified_change |
| H057 | [konva 10.9.0](https://github.com/konvajs/konva/releases/tag/10.9.0) | — | — | 0 / 1 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | unverified_change |
| H058 | [eslint-scope 8.0.2](https://github.com/eslint/eslint-scope/releases/tag/v8.0.2) | — | L6 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | unverified_change |
| H059 | [config 5.0.1](https://github.com/node-config/node-config/releases/tag/v5.0.1) | L2 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H060 | [eslint-config-prettier 10.1.9](https://github.com/prettier/eslint-config-prettier/releases/tag/v10.1.9) | L3 behavior | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H061 | [sortablejs 1.15.7](https://github.com/SortableJS/Sortable/releases/tag/1.15.7) | L1 behavior、L2 behavior | — | 2 / 0 / 0 | 2 / 0 / 0 | 2 / 0 / 0 | — |
| H062 | [natural 8.2.6](https://github.com/NaturalNode/natural/releases/tag/v8.2.6) | L2 behavior `JaroWinklerDistance` | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H063 | [vite-plugin-pwa 1.3.0](https://github.com/vite-pwa/vite-plugin-pwa/releases/tag/v1.3.0) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H064 | [recast 0.24.3](https://github.com/benjamn/recast/releases/tag/v0.24.3) | L6 behavior、L7 behavior | — | 2 / 0 / 0 | 1 / 0 / 1 | 1 / 0 / 1 | unverified_change |
| H065 | [handsontable 6.2.2](https://github.com/handsontable/handsontable/releases/tag/6.2.2) | L2 behavior、L3 behavior | — | 2 / 0 / 0 | 2 / 0 / 0 | 2 / 0 / 0 | — |
| H066 | [element-plus 2.14.7](https://github.com/element-plus/element-plus/releases/tag/2.14.7) | L15 behavior、L17 behavior | — | 1 / 0 / 1 | 0 / 0 / 2 | 0 / 0 / 2 | unverified_change |
| H067 | [sinon 4.2.2](https://github.com/sinonjs/sinon/releases/tag/v4.2.2) | L1 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H068 | [rehype-raw 6.1.1](https://github.com/rehypejs/rehype-raw/releases/tag/6.1.1) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H069 | [typedoc 0.28.19](https://github.com/TypeStrong/typedoc/releases/tag/v0.28.19) | L9 behavior、L10 behavior | — | 2 / 0 / 0 | 2 / 0 / 0 | 2 / 0 / 0 | — |
| H070 | [vuex 4.0.2](https://github.com/vuejs/vuex/releases/tag/v4.0.2) | L3 behavior | — | 1 / 1 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | unverified_change |
| H071 | [hexo 8.1.1](https://github.com/hexojs/hexo/releases/tag/v8.1.1) | L3 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H072 | [mixpanel-browser 2.82.1](https://github.com/mixpanel/mixpanel-js/releases/tag/v2.82.1) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H073 | [localforage 1.10.0](https://github.com/localForage/localForage/releases/tag/1.10.0) | L1 behavior | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H074 | [nx 23.3.2](https://github.com/nrwl/nx/releases/tag/23.3.2) | L5 behavior | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H075 | [cliui 9.0.1](https://github.com/yargs/cliui/releases/tag/v9.0.1) | L6 behavior | — | 0 / 1 / 1 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H076 | [feather-icons 4.29.2](https://github.com/feathericons/feather/releases/tag/v4.29.2) | L3 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H077 | [groq-sdk 1.5.0](https://github.com/groq/groq-typescript/releases/tag/v1.5.0) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H078 | [@electron/asar 4.3.4](https://github.com/electron/asar/releases/tag/v4.3.4) | L6 behavior | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H079 | [long 5.3.2](https://github.com/dcodeIO/long.js/releases/tag/v5.3.2) | — | L3 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H080 | [twilio 6.0.2](https://github.com/twilio/twilio-node/releases/tag/6.0.2) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H081 | [domhandler 6.0.1](https://github.com/fb55/domhandler/releases/tag/v6.0.1) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H082 | [@stylistic/eslint-plugin 6.1.0](https://github.com/eslint-stylistic/eslint-stylistic/releases/tag/v6.1.0) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H083 | [swiper 14.1.0](https://github.com/nolimits4web/swiper/releases/tag/v14.1.0) | L3 behavior、L4 behavior、L5 behavior | — | 3 / 0 / 0 | 1 / 0 / 2 | 1 / 0 / 2 | unverified_change |
| H084 | [express-rate-limit 8.7.6](https://github.com/express-rate-limit/express-rate-limit/releases/tag/v8.7.6) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H085 | [pubnub 7.4.1](https://github.com/pubnub/javascript/releases/tag/v7.4.1) | L5 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H086 | [jspdf 3.0.3](https://github.com/parallax/jsPDF/releases/tag/v3.0.3) | L1 behavior、L4 behavior、L5 behavior、L6 behavior | — | 4 / 0 / 0 | 2 / 0 / 2 | 2 / 0 / 2 | unverified_change |
| H087 | [@auth0/auth0-spa-js 2.31.0](https://github.com/auth0/auth0-spa-js/releases/tag/v2.31.0) | L2 behavior `NetworkError`、L4 behavior `TimeoutError`、L4 behavior `NetworkError` | — | 0 / 2 / 3 | 0 / 0 / 3 | 0 / 0 / 3 | unverified_change |
| H088 | [@mdx-js/mdx 2.2.1](https://github.com/mdx-js/mdx/releases/tag/2.2.1) | — | — | 0 / 1 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | unverified_change |
| H089 | [rollbar 4.2.1](https://github.com/rollbar/rollbar.js/releases/tag/v4.2.1) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H090 | [sweetalert2 11.26.28](https://github.com/sweetalert2/sweetalert2/releases/tag/v11.26.28) | L6 behavior | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H091 | [@bufbuild/protobuf 2.10.2](https://github.com/bufbuild/protobuf-es/releases/tag/v2.10.2) | — | — | 0 / 1 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | unverified_change |
| H092 | [react-intersection-observer 10.1.0](https://github.com/thebuilder/react-intersection-observer/releases/tag/v10.1.0) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H093 | [postgres 3.4.11](https://github.com/porsager/postgres/releases/tag/v3.4.11) | L1 behavior `sql` | — | 0 / 1 / 1 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H094 | [cac 7.1.1](https://github.com/cacjs/cac/releases/tag/v7.1.1) | L3 behavior | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H095 | [knex 3.2.8](https://github.com/knex/knex/releases/tag/3.2.8) | L2 behavior | — | 1 / 1 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | unverified_change |
| H096 | [react-bootstrap 2.10.10](https://github.com/react-bootstrap/react-bootstrap/releases/tag/v2.10.10) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H097 | [pptxgenjs 3.8.0](https://github.com/gitbrent/PptxGenJS/releases/tag/v3.8.0) | — | — | 0 / 1 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | unverified_change |
| H098 | [ts-morph 27.0.2](https://github.com/dsherret/ts-morph/releases/tag/27.0.2) | L3 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H099 | [iron-session 9.1.1](https://github.com/vvo/iron-session/releases/tag/v9.1.1) | L2 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H100 | [csstype 2.6.0](https://github.com/frenic/csstype/releases/tag/v2.6.0) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H101 | [envalid 8.2.0](https://github.com/af/envalid/releases/tag/v8.2.0) | L4 planned_removal `testOnly` | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H102 | [mongodb 4.4.1](https://github.com/mongodb/node-mongodb-native/releases/tag/v4.4.1) | L6 behavior `MongoSystemError` | — | 1 / 1 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H103 | [resend 6.45.0](https://github.com/resend/resend-node/releases/tag/v6.45.0) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H104 | [bull 4.16.3](https://github.com/OptimalBits/bull/releases/tag/v4.16.3) | L6 behavior | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H105 | [tsup 8.5.1](https://github.com/egoist/tsup/releases/tag/v8.5.1) | L3 behavior | L4 | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H106 | [amqplib 2.0.1](https://github.com/amqp-node/amqplib/releases/tag/v2.0.1) | — | — | 0 / 1 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | unverified_change |
| H107 | [react-chartjs-2 6.0.0](https://github.com/reactchartjs/react-chartjs-2/releases/tag/v6.0.0) | L3 breaking、L11 breaking | — | 1 / 2 / 1 | 1 / 0 / 1 | 1 / 0 / 1 | unverified_change |
| H108 | [ua-parser-js 2.0.2](https://github.com/faisalman/ua-parser-js/releases/tag/2.0.2) | — | — | 0 / 1 / 0 | 0 / 1 / 0 | 0 / 1 / 0 | — |
| H109 | [testcontainers 12.0.3](https://github.com/testcontainers/testcontainers-node/releases/tag/v12.0.3) | L5 behavior | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H110 | [moment 2.30.1](https://github.com/moment/moment/releases/tag/2.30.1) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H111 | [unplugin-vue-components 32.1.0](https://github.com/unplugin/unplugin-vue-components/releases/tag/v32.1.0) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H112 | [htmx.org 2.0.10](https://github.com/bigskysoftware/htmx/releases/tag/v2.0.10) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H113 | [@koa/router 15.6.0](https://github.com/koajs/router/releases/tag/v15.6.0) | L4 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H114 | [deck.gl 9.3.11](https://github.com/visgl/deck.gl/releases/tag/v9.3.11) | — | — | 0 / 1 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | unverified_change |
| H115 | [@mui/material 5.16.12](https://github.com/mui/material-ui/releases/tag/v5.16.12) | — | — | 0 / 1 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | unverified_change |
| H116 | [ignore 7.0.8](https://github.com/kaelzhang/node-ignore/releases/tag/7.0.8) | L3 behavior、L4 behavior | — | 2 / 0 / 0 | 0 / 0 / 2 | 0 / 0 / 2 | unverified_change |
| H117 | [@editorjs/editorjs 2.31.7](https://github.com/codex-team/editor.js/releases/tag/v2.31.7) | L1 behavior、L6 behavior | — | 1 / 0 / 1 | 1 / 0 / 1 | 1 / 0 / 1 | — |
| H118 | [unocss 66.10.5](https://github.com/unocss/unocss/releases/tag/v66.10.5) | L4 behavior、L5 behavior | — | 2 / 0 / 0 | 0 / 0 / 2 | 0 / 0 / 2 | unverified_change |
| H119 | [oclif 6.0.20](https://github.com/oclif/oclif/releases/tag/6.0.20) | L3 behavior | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H120 | [chai 6.2.0](https://github.com/chaijs/chai/releases/tag/v6.2.0) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H121 | [mqtt 5.16.1](https://github.com/mqttjs/MQTT.js/releases/tag/v5.16.1) | L5 behavior、L6 behavior | — | 2 / 0 / 0 | 0 / 0 / 2 | 0 / 0 / 2 | unverified_change |
| H122 | [sqlite3 6.0.1](https://github.com/TryGhost/node-sqlite3/releases/tag/v6.0.1) | — | L1 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H123 | [react-leaflet 5.0.0](https://github.com/PaulLeCam/react-leaflet/releases/tag/v5.0.0) | L3 breaking、L4 removal `LeafletProvider` | — | 2 / 0 / 0 | 1 / 0 / 1 | 1 / 0 / 1 | unverified_change |
| H124 | [@testing-library/vue 8.1.0](https://github.com/testing-library/vue-testing-library/releases/tag/v8.1.0) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H125 | [phaser 3.88.2](https://github.com/phaserjs/phaser/releases/tag/v3.88.2) | L3 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H126 | [protobufjs 6.11.3](https://github.com/protobufjs/protobuf.js/releases/tag/v6.11.3) | — | L7 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H127 | [canvas 3.2.3](https://github.com/Automattic/node-canvas/releases/tag/v3.2.3) | — | — | 0 / 1 / 0 | 0 / 1 / 0 | 0 / 1 / 0 | — |
| H128 | [earcut 3.2.4](https://github.com/mapbox/earcut/releases/tag/v3.2.4) | L1 behavior、L2 behavior `deviation` | — | 2 / 0 / 0 | 2 / 0 / 0 | 2 / 0 / 0 | — |
| H129 | [agenda 4.1.3](https://github.com/agenda/agenda/releases/tag/v4.1.3) | L3 behavior、L4 behavior | — | 2 / 1 / 0 | 2 / 0 / 0 | 2 / 0 / 0 | unverified_change |
| H130 | [@angular/cli 21.2.33](https://github.com/angular/angular-cli/releases/tag/v21.2.33) | — | L4 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H131 | [c12 3.3.4](https://github.com/unjs/c12/releases/tag/v3.3.4) | — | — | 0 / 1 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | unverified_change |
| H132 | [nanostores 1.5.5](https://github.com/nanostores/nanostores/releases/tag/1.5.5) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H133 | [pdf-lib 1.17.1](https://github.com/Hopding/pdf-lib/releases/tag/v1.17.1) | L2 behavior、L3 behavior | — | 2 / 0 / 0 | 1 / 0 / 1 | 1 / 0 / 1 | unverified_change |
| H134 | [archiver 5.2.0](https://github.com/archiverjs/node-archiver/releases/tag/5.2.0) | L3 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H135 | [release-it 21.1.1](https://github.com/release-it/release-it/releases/tag/21.1.1) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H136 | [bcrypt 5.1.1](https://github.com/kelektiv/node.bcrypt.js/releases/tag/v5.1.1) | — | — | 0 / 1 / 0 | 0 / 1 / 0 | 0 / 1 / 0 | — |
| H137 | [@hotwired/stimulus 3.2.1](https://github.com/hotwired/stimulus/releases/tag/v3.2.1) | L3 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H138 | [dompurify 3.4.15](https://github.com/cure53/DOMPurify/releases/tag/3.4.15) | L1 behavior | — | 1 / 1 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H139 | [elysia 1.4.32](https://github.com/elysiajs/elysia/releases/tag/1.4.32) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H140 | [@hapi/hapi 21.0.0](https://github.com/hapijs/hapi/releases/tag/v21.0.0) | L3 breaking | — | 1 / 2 / 0 | 0 / 1 / 1 | 0 / 1 / 1 | duplicate_change |
| H141 | [typeorm 0.3.19](https://github.com/typeorm/typeorm/releases/tag/0.3.19) | L3 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H142 | [@capacitor/core 8.7.1](https://github.com/ionic-team/capacitor/releases/tag/8.7.1) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H143 | [mysql2 3.26.6](https://github.com/sidorares/node-mysql2/releases/tag/v3.26.6) | — | — | 0 / 1 / 0 | 0 / 1 / 0 | 0 / 1 / 0 | — |
| H144 | [vfile 6.0.3](https://github.com/vfile/vfile/releases/tag/6.0.3) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H145 | [js-cookie 3.0.8](https://github.com/js-cookie/js-cookie/releases/tag/v3.0.8) | L1 behavior、L2 behavior | — | 2 / 0 / 0 | 0 / 0 / 2 | 0 / 0 / 2 | unverified_change |
| H146 | [nunjucks 3.2.3](https://github.com/mozilla/nunjucks/releases/tag/v3.2.3) | L1 behavior、L4 behavior | L3 | 2 / 0 / 0 | 0 / 0 / 2 | 0 / 0 / 2 | unverified_change |
| H147 | [kysely 0.28.1](https://github.com/kysely-org/kysely/releases/tag/0.28.1) | L11 behavior | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H148 | [@reduxjs/toolkit 2.10.1](https://github.com/reduxjs/redux-toolkit/releases/tag/v2.10.1) | L1 behavior、L5 behavior | — | 1 / 0 / 1 | 1 / 0 / 1 | 1 / 0 / 1 | — |
| H149 | [react 19.3.1](https://github.com/react/react/releases/tag/v19.3.1) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H150 | [unist-util-visit 5.2.0](https://github.com/syntax-tree/unist-util-visit/releases/tag/5.2.0) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H151 | [@shoelace-style/shoelace 2.13.1](https://github.com/shoelace-style/shoelace/releases/tag/v2.13.1) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H152 | [yarn 1.22.22](https://github.com/yarnpkg/yarn/releases/tag/v1.22.22) | L1 behavior、L3 behavior | — | 2 / 0 / 0 | 2 / 0 / 0 | 2 / 0 / 0 | — |
| H153 | [json5 2.2.0](https://github.com/json5/json5/releases/tag/v2.2.0) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H154 | [lowdb 8.0.3](https://github.com/typicode/lowdb/releases/tag/v8.0.3) | L3 behavior | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H155 | [react-icons 3.8.0](https://github.com/react-icons/react-icons/releases/tag/v3.8.0) | L4 breaking | — | 1 / 1 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H156 | [vuetify 4.3.7](https://github.com/vuetifyjs/vuetify/releases/tag/v4.3.7) | L3 behavior | — | 0 / 1 / 1 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H157 | [swagger-ui 5.36.0](https://github.com/swagger-api/swagger-ui/releases/tag/v5.36.0) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H158 | [validator 13.15.23](https://github.com/validatorjs/validator.js/releases/tag/13.15.23) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H159 | [cjs-module-lexer 2.2.1](https://github.com/nodejs/cjs-module-lexer/releases/tag/2.2.1) | L2 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H160 | [alpinejs 3.17.5](https://github.com/alpinejs/alpine/releases/tag/v3.17.5) | L2 behavior | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H161 | [@slack/bolt 4.7.3](https://github.com/slackapi/bolt-js/releases/tag/v4.7.3) | L3 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H162 | [telegraf 4.16.3](https://github.com/telegraf/telegraf/releases/tag/v4.16.3) | L1 behavior | — | 1 / 1 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | unverified_change |
| H163 | [leaflet 1.9.1](https://github.com/Leaflet/Leaflet/releases/tag/v1.9.1) | — | L1 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H164 | [medium-zoom 1.1.1](https://github.com/francoischalifour/medium-zoom/releases/tag/1.1.1) | L3 behavior | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H165 | [openid-client 6.9.1](https://github.com/panva/openid-client/releases/tag/v6.9.1) | L3 behavior、L4 behavior | — | 2 / 1 / 0 | 0 / 0 / 2 | 0 / 0 / 2 | unverified_change |
| H166 | [eslint-plugin-react 7.37.4](https://github.com/jsx-eslint/eslint-plugin-react/releases/tag/v7.37.4) | — | — | 0 / 2 / 0 | 0 / 1 / 0 | 0 / 1 / 0 | unverified_change |
| H167 | [@modelcontextprotocol/sdk 1.32.2](https://github.com/modelcontextprotocol/typescript-sdk/releases/tag/1.32.2) | L2 behavior `Transport`、L3 behavior | — | 1 / 1 / 1 | 1 / 0 / 1 | 1 / 0 / 1 | unverified_change |
| H168 | [release-please 17.11.0](https://github.com/googleapis/release-please/releases/tag/v17.11.0) | — | — | 0 / 1 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | unverified_change |
| H169 | [contentful 11.12.11](https://github.com/contentful/contentful.js/releases/tag/v11.12.11) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H170 | [@apidevtools/json-schema-ref-parser 16.1.0](https://github.com/APIDevTools/json-schema-ref-parser/releases/tag/v16.1.0) | L6 behavior、L8 behavior | — | 2 / 1 / 0 | 0 / 0 / 2 | 0 / 0 / 2 | unverified_change |
| H171 | [formik 2.0.11](https://github.com/jaredpalmer/formik/releases/tag/v2.0.11) | L3 behavior `FieldArray` | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H172 | [stripe 23.3.0](https://github.com/stripe/stripe-node/releases/tag/v23.3.0) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H173 | [cookie 2.0.1](https://github.com/jshttp/cookie/releases/tag/v2.0.1) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H174 | [typescript-eslint 8.59.3](https://github.com/typescript-eslint/typescript-eslint/releases/tag/v8.59.3) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H175 | [remark-gfm 3.0.0](https://github.com/remarkjs/remark-gfm/releases/tag/3.0.0) | — | — | 0 / 2 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | unverified_change |
| H176 | [image-size 1.2.1](https://github.com/image-size/image-size/releases/tag/v1.2.1) | L2 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H177 | [@mantine/core 8.3.18](https://github.com/mantinedev/mantine/releases/tag/8.3.18) | L3 behavior `PasswordInput` | — | 0 / 1 / 1 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H178 | [firebase-admin 14.7.0](https://github.com/firebase/firebase-admin-node/releases/tag/v14.7.0) | L4 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H179 | [webpack-dev-middleware 8.8.0](https://github.com/webpack/webpack-dev-middleware/releases/tag/v8.8.0) | L3 behavior、L5 behavior、L5 deprecation `publishTo`、L5 planned_removal `publishTo`、L5 deprecation `subscribeAll`、L5 planned_removal `subscribeAll` | — | 3 / 0 / 3 | 0 / 0 / 6 | 0 / 0 / 6 | unverified_change |
| H180 | [html-react-parser 6.1.11](https://github.com/remarkablemark/html-react-parser/releases/tag/v6.1.11) | L5 behavior | — | 0 / 1 / 1 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H181 | [react-dnd 16.0.0](https://github.com/react-dnd/react-dnd/releases/tag/v16.0.0) | L2 breaking | — | 1 / 1 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | unverified_change |
| H182 | [fast-xml-parser 5.12.1](https://github.com/NaturalIntelligence/fast-xml-parser/releases/tag/v5.12.1) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H183 | [@hookform/resolvers 7.0.20](https://github.com/react-hook-form/resolvers/releases/tag/v7.0.20) | L5 behavior、L6 behavior | — | 2 / 0 / 0 | 0 / 0 / 2 | 0 / 0 / 2 | unverified_change |
| H184 | [@faker-js/faker 9.0.3](https://github.com/faker-js/faker/releases/tag/v9.0.3) | L4 behavior | L3 | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H185 | [shiki 4.4.1](https://github.com/shikijs/shiki/releases/tag/v4.4.1) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H186 | [mustache 4.2.0](https://github.com/janl/mustache.js/releases/tag/v4.2.0) | — | — | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H187 | [@hono/node-server 2.1.9](https://github.com/honojs/node-server/releases/tag/v2.1.9) | L3 behavior | — | 1 / 2 / 0 | 1 / 1 / 0 | 1 / 1 / 0 | unverified_change |
| H188 | [kafkajs 2.2.4](https://github.com/tulios/kafkajs/releases/tag/v2.2.4) | L4 behavior、L7 behavior、L8 behavior、L9 behavior | — | 3 / 0 / 1 | 1 / 0 / 3 | 1 / 0 / 3 | unverified_change |
| H189 | [better-sqlite3 13.2.0](https://github.com/WiseLibs/better-sqlite3/releases/tag/v13.2.0) | L2 behavior、L3 behavior、L4 behavior | — | 3 / 0 / 0 | 1 / 0 / 2 | 1 / 0 / 2 | unverified_change |
| H190 | [ol 10.6.1](https://github.com/openlayers/openlayers/releases/tag/v10.6.1) | — | — | 0 / 2 / 0 | 0 / 1 / 0 | 0 / 1 / 0 | unverified_change |
| H191 | [formidable 3.5.4](https://github.com/node-formidable/formidable/releases/tag/v3.5.4) | — | — | 0 / 1 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | unverified_change |
| H192 | [dexie 4.0.7](https://github.com/dexie/Dexie.js/releases/tag/v4.0.7) | — | — | 0 / 1 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | unverified_change |
| H193 | [ava 8.4.0](https://github.com/avajs/ava/releases/tag/v8.4.0) | L2 behavior、L3 behavior | — | 1 / 0 / 1 | 0 / 0 / 2 | 0 / 0 / 2 | unverified_change |
| H194 | [react-day-picker 10.0.1](https://github.com/gpbl/react-day-picker/releases/tag/v10.0.1) | L2 behavior | — | 1 / 1 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | unverified_change |
| H195 | [tailwind-merge 2.6.2](https://github.com/dcastil/tailwind-merge/releases/tag/v2.6.2) | — | L4 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | — |
| H196 | [ts-json-schema-generator 2.0.1](https://github.com/vega/ts-json-schema-generator/releases/tag/v2.0.1) | — | — | 0 / 1 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | unverified_change |
| H197 | [react-select 2.4.1](https://github.com/JedWatson/react-select/releases/tag/v2.4.1) | L2 behavior | — | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | — |
| H198 | [preact-render-to-string 6.8.2](https://github.com/preactjs/preact-render-to-string/releases/tag/v6.8.2) | L3 behavior `renderToStringAsync` | L5 | 1 / 0 / 0 | 1 / 0 / 0 | 1 / 0 / 0 | unverified_change |
| H199 | [maplibre-gl 5.24.2](https://github.com/maplibre/maplibre-gl-js/releases/tag/v5.24.2) | L4 behavior | — | 1 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 1 | unverified_change |
| H200 | [bootstrap 5.3.5](https://github.com/twbs/bootstrap/releases/tag/v5.3.5) | L5 behavior | — | 1 / 1 / 0 | 1 / 1 / 0 | 1 / 1 / 0 | — |
