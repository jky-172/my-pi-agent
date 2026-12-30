# 200 份发布的回归明细

每行对应一份原发布，按原顺序保留。B 是宿主按模型所选行号还原的提案，C7 和 C8 分别是旧版和新版宿主的结果。数字依次为 TP / FP / FN，按变更计。后三个变更栏标出证据行号、类型和已知符号。“原分歧行”只列行号，该行不进入共识分数。全零可表示纯负发布或仅有待核实行。H017 按空预测计。

[报告](report.md) · [完整记录](results.json) · [公开发布原文](../flash-200/inputs.json) · [历史留出明细](../flash-200/cases.md)

| ID | 仓库 | B | C7 | C8 | C8 找回的命中 | C8 消除的误报 | C8 仍未命中 | 原分歧行 |
| --- | --- | ---: | ---: | ---: | --- | --- | --- | ---: |
| H001 | typestack/class-validator | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H002 | privatenumber/tsx | 1/0/0 | 0/0/1 | 1/0/0 | 6 行为 tsImport | — | — | — |
| H003 | wooorm/lowlight | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H004 | xmldom/xmldom | 1/0/0 | 0/0/1 | 1/0/0 | 5 行为 | — | — | — |
| H005 | joe-bell/cva | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H006 | open-cli-tools/concurrently | 4/0/0 | 4/0/0 | 4/0/0 | — | — | — | — |
| H007 | eslint-community/eslint-plugin-n | 2/0/0 | 0/0/2 | 2/0/0 | 11 行为、12 行为 | — | — | — |
| H008 | ulid/javascript | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H009 | stylelint/stylelint | 2/0/0 | 2/0/0 | 2/0/0 | — | — | — | — |
| H010 | semantic-release/github | 2/1/0 | 2/0/0 | 2/0/0 | — | — | — | — |
| H011 | nitrojs/nitro | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H012 | authzed/authzed-node | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H013 | unifiedjs/unified | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H014 | mjmlio/mjml | 2/0/0 | 0/0/2 | 2/0/0 | 4 行为、5 行为 | — | — | — |
| H015 | sindresorhus/globals | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H016 | planetscale/database-js | 2/0/0 | 0/0/2 | 2/0/0 | 2 移除、3 不兼容 | — | — | — |
| H017 | pixijs/pixijs | 0/0/1 | 0/0/1 | 0/0/1 | — | — | 2 行为 | 4 |
| H018 | tabler/tabler-icons | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | 1 |
| H019 | node-schedule/node-schedule | 1/0/0 | 0/0/1 | 1/0/0 | 3 行为 gracefulShutdown | — | — | — |
| H020 | octokit/types.ts | 2/0/0 | 0/0/2 | 2/0/0 | 9 移除、10 移除 | — | — | — |
| H021 | FormidableLabs/victory | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H022 | ajv-validator/ajv-cli | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H023 | mholt/PapaParse | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H024 | nestjs/jwt | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H025 | Rich-Harris/magic-string | 2/0/0 | 0/0/2 | 2/0/0 | 3 行为、4 行为 | — | — | — |
| H026 | remeda/remeda | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H027 | parcel-bundler/lightningcss | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H028 | supabase/supabase-js | 1/0/0 | 0/0/1 | 1/0/0 | 5 行为 | — | — | — |
| H029 | thecodrr/fdir | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H030 | amannn/next-intl | 1/0/0 | 0/0/1 | 1/0/0 | 3 行为 | — | — | — |
| H031 | krisk/Fuse | 1/0/0 | 0/0/1 | 1/0/0 | 3 行为 | — | — | — |
| H032 | alexeyraspopov/picocolors | 1/2/0 | 0/0/1 | 1/0/0 | 4 行为 | — | — | — |
| H033 | SuperchupuDev/tinyglobby | 2/0/0 | 2/0/0 | 2/0/0 | — | — | — | — |
| H034 | storybookjs/storybook | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H035 | getsentry/sentry-javascript | 0/1/0 | 0/1/0 | 0/0/0 | — | 1 行为 | — | — |
| H036 | micromatch/picomatch | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H037 | pillarjs/send | 3/0/0 | 0/0/3 | 3/0/0 | 2 行为、3 不兼容、4 行为 | — | — | — |
| H038 | ThomasAribart/json-schema-to-ts | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H039 | pinojs/pino-http | 0/1/0 | 0/1/0 | 0/0/0 | — | 4 行为 | — | — |
| H040 | vercel/serve | 1/1/0 | 0/0/1 | 1/0/0 | 4 行为 | — | — | — |
| H041 | bvaughn/react-window | 4/0/0 | 0/0/4 | 4/0/0 | 1 行为 Grid、1 行为 useVirtualizer、2 行为 Grid、2 行为 useVirtualizer | — | — | — |
| H042 | mourner/rbush | 1/1/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H043 | fastify/fastify-websocket | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H044 | Redocly/redoc | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H045 | hakimel/reveal.js | 1/1/1 | 1/0/1 | 1/0/1 | — | — | 3 移除 | — |
| H046 | vueuse/vueuse | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H047 | primefaces/primereact | 1/1/1 | 1/0/1 | 1/0/1 | — | — | 3 行为 | — |
| H048 | wojtekmaj/react-pdf | 1/0/0 | 0/0/1 | 1/0/0 | 3 行为 | — | — | — |
| H049 | npm/npm-package-arg | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H050 | bowser-js/bowser | 0/1/0 | 0/1/0 | 0/0/0 | — | 3 行为 | — | — |
| H051 | react-dropzone/react-dropzone | 1/0/0 | 0/0/1 | 1/0/0 | 6 行为 | — | — | — |
| H052 | petkaantonov/bluebird | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H053 | Hacker0x01/react-datepicker | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H054 | expressjs/session | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H055 | vitaly-t/pg-promise | 0/1/0 | 0/1/0 | 0/0/0 | — | 1 行为 | — | — |
| H056 | timgit/pg-boss | 2/0/0 | 1/0/1 | 2/0/0 | 5 行为 | — | — | — |
| H057 | konvajs/konva | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H058 | eslint/eslint-scope | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | 6 |
| H059 | node-config/node-config | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H060 | prettier/eslint-config-prettier | 1/0/0 | 0/0/1 | 1/0/0 | 3 行为 | — | — | — |
| H061 | SortableJS/Sortable | 2/0/0 | 2/0/0 | 2/0/0 | — | — | — | — |
| H062 | NaturalNode/natural | 1/0/0 | 0/0/1 | 1/0/0 | 2 行为 JaroWinklerDistance | — | — | — |
| H063 | vite-pwa/vite-plugin-pwa | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H064 | benjamn/recast | 2/0/0 | 1/0/1 | 2/0/0 | 6 行为 | — | — | — |
| H065 | handsontable/handsontable | 2/0/0 | 2/0/0 | 2/0/0 | — | — | — | — |
| H066 | element-plus/element-plus | 1/0/1 | 0/0/2 | 1/0/1 | 15 行为 | — | 17 行为 | — |
| H067 | sinonjs/sinon | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H068 | rehypejs/rehype-raw | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H069 | TypeStrong/typedoc | 2/0/0 | 2/0/0 | 2/0/0 | — | — | — | — |
| H070 | vuejs/vuex | 1/1/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H071 | hexojs/hexo | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H072 | mixpanel/mixpanel-js | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H073 | localForage/localForage | 1/0/0 | 0/0/1 | 1/0/0 | 1 行为 | — | — | — |
| H074 | nrwl/nx | 1/0/0 | 0/0/1 | 1/0/0 | 5 行为 | — | — | — |
| H075 | yargs/cliui | 0/1/1 | 0/0/1 | 0/0/1 | — | — | 6 行为 | — |
| H076 | feathericons/feather | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H077 | groq/groq-typescript | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H078 | electron/asar | 1/0/0 | 0/0/1 | 1/0/0 | 6 行为 | — | — | — |
| H079 | dcodeIO/long.js | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | 3 |
| H080 | twilio/twilio-node | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H081 | fb55/domhandler | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H082 | eslint-stylistic/eslint-stylistic | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H083 | nolimits4web/swiper | 3/0/0 | 1/0/2 | 3/0/0 | 4 行为、5 行为 | — | — | — |
| H084 | express-rate-limit/express-rate-limit | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H085 | pubnub/javascript | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H086 | parallax/jsPDF | 4/0/0 | 2/0/2 | 4/0/0 | 1 行为、6 行为 | — | — | — |
| H087 | auth0/auth0-spa-js | 0/2/3 | 0/0/3 | 0/0/3 | — | — | 2 行为 NetworkError、4 行为 TimeoutError、4 行为 NetworkError | — |
| H088 | mdx-js/mdx | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H089 | rollbar/rollbar.js | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H090 | sweetalert2/sweetalert2 | 1/0/0 | 0/0/1 | 1/0/0 | 6 行为 | — | — | — |
| H091 | bufbuild/protobuf-es | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H092 | thebuilder/react-intersection-observer | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H093 | porsager/postgres | 0/1/1 | 0/0/1 | 0/0/1 | — | — | 1 行为 sql | — |
| H094 | cacjs/cac | 1/0/0 | 0/0/1 | 1/0/0 | 3 行为 | — | — | — |
| H095 | knex/knex | 1/1/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H096 | react-bootstrap/react-bootstrap | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H097 | gitbrent/PptxGenJS | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H098 | dsherret/ts-morph | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H099 | vvo/iron-session | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H100 | frenic/csstype | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H101 | af/envalid | 1/0/0 | 0/0/1 | 1/0/0 | 4 计划移除 testOnly | — | — | — |
| H102 | mongodb/node-mongodb-native | 1/1/0 | 0/0/1 | 1/0/0 | 6 行为 MongoSystemError | — | — | — |
| H103 | resend/resend-node | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H104 | OptimalBits/bull | 1/0/0 | 0/0/1 | 1/0/0 | 6 行为 | — | — | — |
| H105 | egoist/tsup | 1/0/0 | 0/0/1 | 1/0/0 | 3 行为 | — | — | 4 |
| H106 | amqp-node/amqplib | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H107 | reactchartjs/react-chartjs-2 | 1/2/1 | 1/0/1 | 1/0/1 | — | — | 11 不兼容 | — |
| H108 | faisalman/ua-parser-js | 0/1/0 | 0/1/0 | 0/0/0 | — | 3 行为 | — | — |
| H109 | testcontainers/testcontainers-node | 1/0/0 | 0/0/1 | 1/0/0 | 5 行为 | — | — | — |
| H110 | moment/moment | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H111 | unplugin/unplugin-vue-components | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H112 | bigskysoftware/htmx | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H113 | koajs/router | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H114 | visgl/deck.gl | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H115 | mui/material-ui | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H116 | kaelzhang/node-ignore | 2/0/0 | 0/0/2 | 2/0/0 | 3 行为、4 行为 | — | — | — |
| H117 | codex-team/editor.js | 1/0/1 | 1/0/1 | 1/0/1 | — | — | 1 行为 | — |
| H118 | unocss/unocss | 2/0/0 | 0/0/2 | 2/0/0 | 4 行为、5 行为 | — | — | — |
| H119 | oclif/oclif | 1/0/0 | 0/0/1 | 1/0/0 | 3 行为 | — | — | — |
| H120 | chaijs/chai | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H121 | mqttjs/MQTT.js | 2/0/0 | 0/0/2 | 2/0/0 | 5 行为、6 行为 | — | — | — |
| H122 | TryGhost/node-sqlite3 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | 1 |
| H123 | PaulLeCam/react-leaflet | 2/0/0 | 1/0/1 | 2/0/0 | 3 不兼容 | — | — | — |
| H124 | testing-library/vue-testing-library | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H125 | phaserjs/phaser | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H126 | protobufjs/protobuf.js | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | 7 |
| H127 | Automattic/node-canvas | 0/1/0 | 0/1/0 | 0/0/0 | — | 2 行为 | — | — |
| H128 | mapbox/earcut | 2/0/0 | 2/0/0 | 2/0/0 | — | — | — | — |
| H129 | agenda/agenda | 2/1/0 | 2/0/0 | 2/0/0 | — | — | — | — |
| H130 | angular/angular-cli | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | 4 |
| H131 | unjs/c12 | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H132 | nanostores/nanostores | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H133 | Hopding/pdf-lib | 2/0/0 | 1/0/1 | 2/0/0 | 2 行为 | — | — | — |
| H134 | archiverjs/node-archiver | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H135 | release-it/release-it | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H136 | kelektiv/node.bcrypt.js | 0/1/0 | 0/1/0 | 0/0/0 | — | 3 行为 | — | — |
| H137 | hotwired/stimulus | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H138 | cure53/DOMPurify | 1/1/0 | 0/0/1 | 1/0/0 | 1 行为 | — | — | — |
| H139 | elysiajs/elysia | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H140 | hapijs/hapi | 1/2/0 | 0/1/1 | 1/0/0 | 3 不兼容 | 3 行为 | — | — |
| H141 | typeorm/typeorm | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H142 | ionic-team/capacitor | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H143 | sidorares/node-mysql2 | 0/1/0 | 0/1/0 | 0/0/0 | — | 6 行为 | — | — |
| H144 | vfile/vfile | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H145 | js-cookie/js-cookie | 2/0/0 | 0/0/2 | 2/0/0 | 1 行为、2 行为 | — | — | — |
| H146 | mozilla/nunjucks | 2/0/0 | 0/0/2 | 2/0/0 | 1 行为、4 行为 | — | — | 3 |
| H147 | kysely-org/kysely | 1/0/0 | 0/0/1 | 1/0/0 | 11 行为 | — | — | — |
| H148 | reduxjs/redux-toolkit | 1/0/1 | 1/0/1 | 1/0/1 | — | — | 5 行为 | — |
| H149 | react/react | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H150 | syntax-tree/unist-util-visit | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H151 | shoelace-style/shoelace | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H152 | yarnpkg/yarn | 2/0/0 | 2/0/0 | 2/0/0 | — | — | — | — |
| H153 | json5/json5 | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H154 | typicode/lowdb | 1/0/0 | 0/0/1 | 1/0/0 | 3 行为 | — | — | — |
| H155 | react-icons/react-icons | 1/1/0 | 0/0/1 | 1/0/0 | 4 不兼容 | — | — | — |
| H156 | vuetifyjs/vuetify | 0/1/1 | 0/0/1 | 0/0/1 | — | — | 3 行为 | — |
| H157 | swagger-api/swagger-ui | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H158 | validatorjs/validator.js | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H159 | nodejs/cjs-module-lexer | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H160 | alpinejs/alpine | 1/0/0 | 0/0/1 | 1/0/0 | 2 行为 | — | — | — |
| H161 | slackapi/bolt-js | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H162 | telegraf/telegraf | 1/1/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H163 | Leaflet/Leaflet | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | 1 |
| H164 | francoischalifour/medium-zoom | 1/0/0 | 0/0/1 | 1/0/0 | 3 行为 | — | — | — |
| H165 | panva/openid-client | 2/1/0 | 0/0/2 | 2/0/0 | 3 行为、4 行为 | — | — | — |
| H166 | jsx-eslint/eslint-plugin-react | 0/2/0 | 0/1/0 | 0/0/0 | — | 3 行为 | — | — |
| H167 | modelcontextprotocol/typescript-sdk | 1/1/1 | 1/0/1 | 1/0/1 | — | — | 2 行为 Transport | — |
| H168 | googleapis/release-please | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H169 | contentful/contentful.js | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H170 | APIDevTools/json-schema-ref-parser | 2/1/0 | 0/0/2 | 2/0/0 | 6 行为、8 行为 | — | — | — |
| H171 | jaredpalmer/formik | 1/0/0 | 0/0/1 | 1/0/0 | 3 行为 FieldArray | — | — | — |
| H172 | stripe/stripe-node | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H173 | jshttp/cookie | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H174 | typescript-eslint/typescript-eslint | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H175 | remarkjs/remark-gfm | 0/2/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H176 | image-size/image-size | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H177 | mantinedev/mantine | 0/1/1 | 0/0/1 | 0/0/1 | — | — | 3 行为 PasswordInput | — |
| H178 | firebase/firebase-admin-node | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H179 | webpack/webpack-dev-middleware | 3/0/3 | 0/0/6 | 3/0/3 | 5 行为、5 弃用 publishTo、5 弃用 subscribeAll | — | 3 行为、5 计划移除 publishTo、5 计划移除 subscribeAll | — |
| H180 | remarkablemark/html-react-parser | 0/1/1 | 0/0/1 | 0/0/1 | — | — | 5 行为 | — |
| H181 | react-dnd/react-dnd | 1/1/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H182 | NaturalIntelligence/fast-xml-parser | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H183 | react-hook-form/resolvers | 2/0/0 | 0/0/2 | 2/0/0 | 5 行为、6 行为 | — | — | — |
| H184 | faker-js/faker | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | 3 |
| H185 | shikijs/shiki | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H186 | janl/mustache.js | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H187 | honojs/node-server | 1/2/0 | 1/1/0 | 1/0/0 | — | 5 行为 | — | — |
| H188 | tulios/kafkajs | 3/0/1 | 1/0/3 | 3/0/1 | 7 行为、9 行为 | — | 4 行为 | — |
| H189 | WiseLibs/better-sqlite3 | 3/0/0 | 1/0/2 | 3/0/0 | 2 行为、4 行为 | — | — | — |
| H190 | openlayers/openlayers | 0/2/0 | 0/1/0 | 0/0/0 | — | 4 行为 | — | — |
| H191 | node-formidable/formidable | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H192 | dexie/Dexie.js | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H193 | avajs/ava | 1/0/1 | 0/0/2 | 1/0/1 | 3 行为 | — | 2 行为 | — |
| H194 | gpbl/react-day-picker | 1/1/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H195 | dcastil/tailwind-merge | 0/0/0 | 0/0/0 | 0/0/0 | — | — | — | 4 |
| H196 | vega/ts-json-schema-generator | 0/1/0 | 0/0/0 | 0/0/0 | — | — | — | — |
| H197 | JedWatson/react-select | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | — |
| H198 | preactjs/preact-render-to-string | 1/0/0 | 1/0/0 | 1/0/0 | — | — | — | 5 |
| H199 | maplibre/maplibre-gl-js | 1/0/0 | 0/0/1 | 1/0/0 | 4 行为 | — | — | — |
| H200 | twbs/bootstrap | 1/1/0 | 1/1/0 | 1/0/0 | — | 1 行为 | — | — |
