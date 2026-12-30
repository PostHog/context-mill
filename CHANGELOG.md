# Changelog

## [1.76.0](https://github.com/PostHog/context-mill/compare/v1.75.0...v1.76.0) (2026-12-30)


### Features

* **java:** move the Spring Boot example to posthog-spring-boot-starter ([#658](https://github.com/PostHog/context-mill/issues/658)) ([aed2025](https://github.com/PostHog/context-mill/commit/aed2025c3ab67cca29d80a4fd8bc980fd7174452))

## [1.75.0](https://github.com/PostHog/context-mill/compare/v1.74.0...v1.75.0) (2026-12-28)


### Features

* **skills:** connect warehouse sources through the wizard's connect_sources tool ([#611](https://github.com/PostHog/context-mill/issues/611)) ([0a0643b](https://github.com/PostHog/context-mill/commit/0a0643bf15e8f0d718f984930a002c78df8b9661))

## [1.74.0](https://github.com/PostHog/context-mill/compare/v1.73.0...v1.74.0) (2026-12-21)


### Features

* **data-warehouse-source:** send catalog hints from ORM models ([#577](https://github.com/PostHog/context-mill/issues/577)) ([20661ad](https://github.com/PostHog/context-mill/commit/20661ad7aec6d3a529cf0f76a761c807b79acf7c))
* **error-tracking:** add Java error tracking and JVM source upload ([#627](https://github.com/PostHog/context-mill/issues/627)) ([3f5c85c](https://github.com/PostHog/context-mill/commit/3f5c85c74d59462d3f0c46ce4976437273f787ac))
* **integration:** add a Bun framework pack and Bun error tracking skills ([#628](https://github.com/PostHog/context-mill/issues/628)) ([ea0dc06](https://github.com/PostHog/context-mill/commit/ea0dc067dda350e93420cdecca6ca4965f5ce42e))
* **migrate-email:** attachments for SendGrid ([#518](https://github.com/PostHog/context-mill/issues/518)) ([0ae99a9](https://github.com/PostHog/context-mill/commit/0ae99a9604021b6c12b3029d373a6f8fb9010db1))
* **migrate-email:** support Resend batch.send migrations ([#625](https://github.com/PostHog/context-mill/issues/625)) ([e137ef9](https://github.com/PostHog/context-mill/commit/e137ef9fdbf7c8d77ab10f92668a253738dbf0e0))
* **skills:** map trace structure and check ai_events in instrument-ai-observability ([#630](https://github.com/PostHog/context-mill/issues/630)) ([3eb3305](https://github.com/PostHog/context-mill/commit/3eb3305eb1a8fc1124d6631504c79ab5f794b46d))
* **skills:** move Mailgun sends to PostHog ([#461](https://github.com/PostHog/context-mill/issues/461)) ([870e822](https://github.com/PostHog/context-mill/commit/870e822530f0465a896f6692157fbf1de760d96b))
* **skills:** move Postmark sends to PostHog ([#460](https://github.com/PostHog/context-mill/issues/460)) ([e065115](https://github.com/PostHog/context-mill/commit/e065115661c04cccc64f7fd4f05fd9f1250a7284))
* **skills:** move SMTP sends to PostHog ([#463](https://github.com/PostHog/context-mill/issues/463)) ([f779f22](https://github.com/PostHog/context-mill/commit/f779f22addff1f92f74d65e490c2d0783e9a0ed2))
* **skills:** serve error tracking upload and release skills to agents ([#648](https://github.com/PostHog/context-mill/issues/648)) ([81ed10d](https://github.com/PostHog/context-mill/commit/81ed10debd9a73b5ae50be73b98b7bdbafdf392f))


### Bug Fixes

* **build:** strip the posthog.com agent signpost from fetched docs ([#631](https://github.com/PostHog/context-mill/issues/631)) ([2e91740](https://github.com/PostHog/context-mill/commit/2e91740ec8d0c5713c434ac0028f9f9e38d90c2b))
* **migrate-email:** consolidate attachment rules and clarify template check ([#612](https://github.com/PostHog/context-mill/issues/612)) ([9a889fe](https://github.com/PostHog/context-mill/commit/9a889feeb7086ce6c18aa94e06069f9aa8c6261d))
* **migrate-email:** hand a kept shared change to a site that still uses it ([#629](https://github.com/PostHog/context-mill/issues/629)) ([c3a0cf3](https://github.com/PostHog/context-mill/commit/c3a0cf31d8a2c68b519d16b2c6fde1e89113f088))
* **migrate-email:** hand a kept shared module to a site that still uses it ([#632](https://github.com/PostHog/context-mill/issues/632)) ([3cdbb13](https://github.com/PostHog/context-mill/commit/3cdbb13d81def02a5caf0805c15a02cd71871d59))
* **migrate-email:** record each change in a shared file, and undo a site in Step 7 like Step 8 ([#618](https://github.com/PostHog/context-mill/issues/618)) ([dd427c6](https://github.com/PostHog/context-mill/commit/dd427c6cacb0b4b94702ed0b5a8b982d2f273786))
* **skills:** strip Flutter scaffolding from omnibus skills and raise skill size limit to 1.5MB ([#657](https://github.com/PostHog/context-mill/issues/657)) ([bd23a78](https://github.com/PostHog/context-mill/commit/bd23a78aea59667242372779558554c969adc0aa))
* **skills:** upgrade openai to the range @posthog/ai@8 supports ([#626](https://github.com/PostHog/context-mill/issues/626)) ([de7f2ce](https://github.com/PostHog/context-mill/commit/de7f2ce8a91397ce45fdf6761e73e401e0720dae))

## [1.73.0](https://github.com/PostHog/context-mill/compare/v1.72.0...v1.73.0) (2026-12-12)


### Features

* **migrate-email:** add shared file attachment rules ([#607](https://github.com/PostHog/context-mill/issues/607)) ([32b39b8](https://github.com/PostHog/context-mill/commit/32b39b868f6ad4a49d4474e1f0776958d81e3a90))
* **migrate-email:** support Resend scheduledAt and 7-day key retention ([#602](https://github.com/PostHog/context-mill/issues/602)) ([26a1e82](https://github.com/PostHog/context-mill/commit/26a1e82849474e95172b45a1216c4bb15d31fe06))
* **migrate-email:** write JavaScript and TypeScript emails with React Email ([#487](https://github.com/PostHog/context-mill/issues/487)) ([41fcd2e](https://github.com/PostHog/context-mill/commit/41fcd2ecb9f4bbb652849c89bf71da5d6a6ef6ee))
* **skills:** move Amazon SES sends to PostHog ([#464](https://github.com/PostHog/context-mill/issues/464)) ([572d6db](https://github.com/PostHog/context-mill/commit/572d6dbbe672d2322d0973a99b2490417a567212))
* **skills:** move Brevo sends to PostHog ([#465](https://github.com/PostHog/context-mill/issues/465)) ([b45663f](https://github.com/PostHog/context-mill/commit/b45663fdac027ad52b980208d45e245e2864800b))
* **skills:** move error tracking uploads and release linking to hog ([#605](https://github.com/PostHog/context-mill/issues/605)) ([559124e](https://github.com/PostHog/context-mill/commit/559124e970cc7b803751e8d8c8193fb4c838b50a))
* **skills:** move Loops sends to PostHog ([#462](https://github.com/PostHog/context-mill/issues/462)) ([7f2bd98](https://github.com/PostHog/context-mill/commit/7f2bd98a713c21a884c722f49dbb614e8efd096d))
* **skills:** move Mailjet sends to PostHog ([#466](https://github.com/PostHog/context-mill/issues/466)) ([b2b0f5d](https://github.com/PostHog/context-mill/commit/b2b0f5df8deb75b55544cfcc7f29ab88280552f1))
* **skills:** move Mandrill sends to PostHog ([#467](https://github.com/PostHog/context-mill/issues/467)) ([4bdbadb](https://github.com/PostHog/context-mill/commit/4bdbadb4cff674834d9e57e468e14fdf6b17bbc5))
* **skills:** move SparkPost sends to PostHog ([#468](https://github.com/PostHog/context-mill/issues/468)) ([b751014](https://github.com/PostHog/context-mill/commit/b751014e6d3abae84100eb7cb182b73e9af3deb7))
* **skills:** rename instrument-llm-analytics to instrument-ai-observability ([#604](https://github.com/PostHog/context-mill/issues/604)) ([5f1da19](https://github.com/PostHog/context-mill/commit/5f1da19242d464bc47895b33e43a03d54e3de328))


### Bug Fixes

* **skills:** fetch SDK references from their /docs/libraries URLs ([#613](https://github.com/PostHog/context-mill/issues/613)) ([a75085c](https://github.com/PostHog/context-mill/commit/a75085c12e0d09263d3a1989dac94c2c91ac81d4))
* **warlock:** let warn-action matches pass the build ([#608](https://github.com/PostHog/context-mill/issues/608)) ([5377549](https://github.com/PostHog/context-mill/commit/53775494d10a30729a67092f86bb62d3a19d3f52))

## [1.72.0](https://github.com/PostHog/context-mill/compare/v1.71.0...v1.72.0) (2026-12-04)


### Features

* **commandments:** tell React Native 5.x installs to pass `projectToken` to `PostHogProvider` and follow the 5.0 migration guide for flag hooks ([#578](https://github.com/PostHog/context-mill/issues/578)) ([c3a24c8](https://github.com/PostHog/context-mill/commit/c3a24c857d01565425962f01fa8d3633f1202ff5))
* **examples:** move the React Native and Expo apps to posthog-react-native 5.0.0 ([#578](https://github.com/PostHog/context-mill/issues/578), [#599](https://github.com/PostHog/context-mill/issues/599)) ([c0cbb53](https://github.com/PostHog/context-mill/commit/c0cbb53956b9a244c9da94bee51273deb5c01ef0))

## [1.71.0](https://github.com/PostHog/context-mill/compare/v1.70.0...v1.71.0) (2026-12-03)


### Features

* **marketplace:** publish web analytics, data warehouse, experiments and surveys plugins ([#592](https://github.com/PostHog/context-mill/issues/592)) ([a65d666](https://github.com/PostHog/context-mill/commit/a65d666ef7664e8e9540d0c9f2912edba551cd62))
* **marketplace:** rename posthog-llm-analytics to posthog-ai-observability ([#593](https://github.com/PostHog/context-mill/issues/593)) ([2b0c2ed](https://github.com/PostHog/context-mill/commit/2b0c2ed670ad9065f0597cc1948e93a4f04ba0ff))
* **skills:** add experiments and surveys setup skills ([#591](https://github.com/PostHog/context-mill/issues/591)) ([36d4a0b](https://github.com/PostHog/context-mill/commit/36d4a0b8357b52396dc2970a4264175301f1227e))
* **skills:** add web analytics and data warehouse setup skills ([#588](https://github.com/PostHog/context-mill/issues/588)) ([92afc7c](https://github.com/PostHog/context-mill/commit/92afc7c1129ae64fa7ef5c317e2c615d105db901))
* **skills:** give the hog cli form wherever skills name posthog mcp tools ([#594](https://github.com/PostHog/context-mill/issues/594)) ([5cdff37](https://github.com/PostHog/context-mill/commit/5cdff375145d64a47332bc18b47dd1bf7f784ee3))
* **skills:** let a skill keep its former names as aliases ([#589](https://github.com/PostHog/context-mill/issues/589)) ([786f8a1](https://github.com/PostHog/context-mill/commit/786f8a125452973d7590291b7eb90cf59a0a057b))


### Bug Fixes

* **skills:** retry the SDK add without lifecycle scripts when project scripts fail ([#587](https://github.com/PostHog/context-mill/issues/587)) ([4f2c317](https://github.com/PostHog/context-mill/commit/4f2c317d340869ea302ffd9ecd04ee47e748034f))
* **skills:** state the real capture_pageleave default ([#590](https://github.com/PostHog/context-mill/issues/590)) ([3752dc9](https://github.com/PostHog/context-mill/commit/3752dc9ec91d21eb8704bf87c41eedbd48ec3775))

## [1.70.0](https://github.com/PostHog/context-mill/compare/v1.69.0...v1.70.0) (2026-12-01)


### Features

* **skills:** let an omnibus skill say who it is for ([#561](https://github.com/PostHog/context-mill/issues/561)) ([b0d33ca](https://github.com/PostHog/context-mill/commit/b0d33caf563aae4e6e8422978ab83b7d10122066))
* **skills:** publish SDK skills per major for projects on an older SDK ([#546](https://github.com/PostHog/context-mill/issues/546)) ([e5f3562](https://github.com/PostHog/context-mill/commit/e5f35624bd90ae750f63ff9b9e44ecd89cde2bd4))


### Bug Fixes

* **examples:** make the example apps follow the install rules they teach ([#567](https://github.com/PostHog/context-mill/issues/567)) ([b67f4ec](https://github.com/PostHog/context-mill/commit/b67f4eccb365ccf710da55c96468db9a578840bd))
* **integration:** plain HTML sites get the HTML snippet, not a package install ([#566](https://github.com/PostHog/context-mill/issues/566)) ([553f9ca](https://github.com/PostHog/context-mill/commit/553f9ca4a6055d44305be9a429fb70a258ed8b34))
* **self-driving:** describe GA usage-based billing, not beta pricing ([#557](https://github.com/PostHog/context-mill/issues/557)) ([5a52866](https://github.com/PostHog/context-mill/commit/5a528664514d910688e1ce4c425633cb85647457))

## [1.69.0](https://github.com/PostHog/context-mill/compare/v1.68.0...v1.69.0) (2026-11-26)


### Features

* **build:** check every wizard framework resolves in each picked skill family ([#549](https://github.com/PostHog/context-mill/issues/549)) ([08af9c3](https://github.com/PostHog/context-mill/commit/08af9c3d68c98cd29751cc79494a0637bc324222))
* **integration:** teach React Router error tracking ([#556](https://github.com/PostHog/context-mill/issues/556)) ([9fdf5a3](https://github.com/PostHog/context-mill/commit/9fdf5a372314a28a61e8a5830ac43cf54ef72a8c))


### Bug Fixes

* **migrate-email:** a fixed tracking enable wins, run-time clicks stay off templates ([#547](https://github.com/PostHog/context-mill/issues/547)) ([e7851f7](https://github.com/PostHog/context-mill/commit/e7851f709c78068b669cd2558ce2033240885d08))
* **migrate-email:** open-event exception only when nobody knows, plain-text links need no sensitive mark ([#559](https://github.com/PostHog/context-mill/issues/559)) ([5ebdf4f](https://github.com/PostHog/context-mill/commit/5ebdf4fe06e0efe520056aa449d8e080eddf825a))
* **skills:** fetch the iOS reference once ([#553](https://github.com/PostHog/context-mill/issues/553)) ([cb24aa8](https://github.com/PostHog/context-mill/commit/cb24aa8c41417082002620827e1e9bcf9fd963c4))

## [1.68.0](https://github.com/PostHog/context-mill/compare/v1.67.0...v1.68.0) (2026-11-23)


### Features

* **migrate-email:** map provider tracking settings to tracking and sensitive ([#486](https://github.com/PostHog/context-mill/issues/486)) ([ee1402d](https://github.com/PostHog/context-mill/commit/ee1402d1fa3ae759e902c69664cb7c8a17542ff3))
* **spend-audit:** add the spend audit agent flow ([#474](https://github.com/PostHog/context-mill/issues/474)) ([76a2515](https://github.com/PostHog/context-mill/commit/76a2515524ae9ac8882204d336792b2892883f23))


### Bug Fixes

* **error-tracking-upload-source-maps:** require the tls feature on the Rust blocking client ([#542](https://github.com/PostHog/context-mill/issues/542)) ([44f8572](https://github.com/PostHog/context-mill/commit/44f85725edb7f037bc8e8f5a487f048c044b8838))
* **migrate-email:** leave send retries to PostHog's SDK ([#541](https://github.com/PostHog/context-mill/issues/541)) ([b4d7cd9](https://github.com/PostHog/context-mill/commit/b4d7cd95ace947803285f7f29757f2cef727db03))
* **revenue-analytics:** preserve Stripe checkout references ([#543](https://github.com/PostHog/context-mill/issues/543)) ([e16d485](https://github.com/PostHog/context-mill/commit/e16d485fe4a15b344a700a19f4d5bba5416b9eed))

## [1.67.0](https://github.com/PostHog/context-mill/compare/v1.66.0...v1.67.0) (2026-11-17)


### Features

* **agents:** stop publishing the orchestrator prompts ([#536](https://github.com/PostHog/context-mill/issues/536)) ([33b6cf2](https://github.com/PostHog/context-mill/commit/33b6cf278049fd2300deb88d7e66797d0f35cc02))
* **integration:** publish each orchestrator step as one skill ([#537](https://github.com/PostHog/context-mill/issues/537)) ([333072f](https://github.com/PostHog/context-mill/commit/333072f629625524c702ba59e2f04c8fe87ff8dd))
* **menu:** say which projects a skill serves in its tags alone ([#538](https://github.com/PostHog/context-mill/issues/538)) ([4a9250f](https://github.com/PostHog/context-mill/commit/4a9250fb9fb27df7f4efec967f0e9f5c9a9b0d23))
* **skills:** move SendGrid sends to PostHog in every SDK language ([#459](https://github.com/PostHog/context-mill/issues/459)) ([45e6e07](https://github.com/PostHog/context-mill/commit/45e6e070b9928a6c8b2777c83954b788db02aa4a))
* **skills:** publish sending-transactional-emails for the Wizard ([#456](https://github.com/PostHog/context-mill/issues/456)) ([8594917](https://github.com/PostHog/context-mill/commit/8594917edaac20cdc052175ecac20deab5c5f263))


### Bug Fixes

* **migrate-email:** collect before-cutover plan notes in Step 9 ([#525](https://github.com/PostHog/context-mill/issues/525)) ([24ee0ea](https://github.com/PostHog/context-mill/commit/24ee0ea2b5ae7fe82324c544f06c2e3527cde278))

## [1.66.0](https://github.com/PostHog/context-mill/compare/v1.65.0...v1.66.0) (2026-11-16)


### Features

* **integration:** make the integration config a variant table with per-product pages ([#528](https://github.com/PostHog/context-mill/issues/528)) ([1c25a25](https://github.com/PostHog/context-mill/commit/1c25a25b4d748c1397b0daeee13da645f32af0bf))
* **integration:** publish each step skill once, completed from the framework's pack ([#529](https://github.com/PostHog/context-mill/issues/529)) ([a2a8df4](https://github.com/PostHog/context-mill/commit/a2a8df465147e9e1bb2eebc695294a0d2d8919ee))


### Bug Fixes

* **skills:** read the project token and host from project-get ([#511](https://github.com/PostHog/context-mill/issues/511)) ([d5ba3bb](https://github.com/PostHog/context-mill/commit/d5ba3bb520629b4726155092787f594acb68fbd2))

## [1.65.0](https://github.com/PostHog/context-mill/compare/v1.64.0...v1.65.0) (2026-11-13)


### Features

* **menu:** describe skills with title, description and tags ([#447](https://github.com/PostHog/context-mill/issues/447)) ([8a38619](https://github.com/PostHog/context-mill/commit/8a38619670b30ddc07828912fb524f43885ef565))
* **migrate-email:** move Resend sends in every PostHog SDK's language ([#472](https://github.com/PostHog/context-mill/issues/472)) ([8cd7381](https://github.com/PostHog/context-mill/commit/8cd73810fa6ece1d62744b07e8acc80fe1708e9d))
* **skills:** add instrument-reverse-proxy skill ([#512](https://github.com/PostHog/context-mill/issues/512)) ([66175c2](https://github.com/PostHog/context-mill/commit/66175c221ba18209619c931811efd9925e2bb752))
* **skills:** add the migrate-email skill with a Resend variant ([#450](https://github.com/PostHog/context-mill/issues/450)) ([ff49233](https://github.com/PostHog/context-mill/commit/ff492334f81220b4010aad4c40655a578c1a4b4c))
* **skills:** move Resend sends to posthog-node in migrate-email ([#451](https://github.com/PostHog/context-mill/issues/451)) ([a66a9fe](https://github.com/PostHog/context-mill/commit/a66a9fe79281c3ba51e788cf07ed9fc5c76d49aa))


### Bug Fixes

* use posthog-js directly in the Gatsby example ([#520](https://github.com/PostHog/context-mill/issues/520)) ([cdcd9e3](https://github.com/PostHog/context-mill/commit/cdcd9e3104c81e177f067133ed5d5cc39220bf5b))

## [1.64.0](https://github.com/PostHog/context-mill/compare/v1.63.0...v1.64.0) (2026-11-11)


### Features

* install SDKs at the docs' version and keep agents on today's majors ([#502](https://github.com/PostHog/context-mill/issues/502)) ([e355882](https://github.com/PostHog/context-mill/commit/e35588261d7bee276ac37a800ce4712cbdc4a8a3))


### Bug Fixes

* **example-apps:** move the Go and Rust examples to the current SDK releases ([#506](https://github.com/PostHog/context-mill/issues/506)) ([e4ecff4](https://github.com/PostHog/context-mill/commit/e4ecff491455e4b1b63323f95c45d2451ffecc82))
* **example-apps:** move the Python, Node and Laravel examples to the docs' pins ([#508](https://github.com/PostHog/context-mill/issues/508)) ([0281698](https://github.com/PostHog/context-mill/commit/02816989a2685d93127aeca4eba5b595d66bc812))
* **integration-v2:** install the bare package name when the docs pin no version ([#505](https://github.com/PostHog/context-mill/issues/505)) ([665c2f3](https://github.com/PostHog/context-mill/commit/665c2f3d65b9ecf8e9fe8f5d48e73f2231acb5b8))
* **integration-v2:** take the install version from the library doc ([#507](https://github.com/PostHog/context-mill/issues/507)) ([7dbcee7](https://github.com/PostHog/context-mill/commit/7dbcee75921f1be38a2304f6e4f097f645a60ace))

## [1.63.0](https://github.com/PostHog/context-mill/compare/v1.62.0...v1.63.0) (2026-11-10)


### Features

* **examples:** use the posthog laravel sdk in the laravel example ([#497](https://github.com/PostHog/context-mill/issues/497)) ([45bf02f](https://github.com/PostHog/context-mill/commit/45bf02fa654c69e6ff5f50c6990ffadddf79f6ed))
* **skills:** add eight framework examples to the install skills ([#495](https://github.com/PostHog/context-mill/issues/495)) ([2a62006](https://github.com/PostHog/context-mill/commit/2a620065ddeca32910aef6328ba7e613fa66ba52))
* **skills:** add install rules and missing SDK docs to the install skills ([#494](https://github.com/PostHog/context-mill/issues/494)) ([5eedf2f](https://github.com/PostHog/context-mill/commit/5eedf2f630786ef48331b0c243b7c112f5b16736))
* **skills:** add server examples to the install skills ([#492](https://github.com/PostHog/context-mill/issues/492)) ([68a6f1f](https://github.com/PostHog/context-mill/commit/68a6f1fec970fd6517402211ea56d9a4c04e2816))
* **skills:** fold agent eval findings into the install skills ([#491](https://github.com/PostHog/context-mill/issues/491)) ([91732f1](https://github.com/PostHog/context-mill/commit/91732f16a8effd8ef1686206d9785e54964e49c3))
* **skills:** refresh the browser examples the install skills copy ([#493](https://github.com/PostHog/context-mill/issues/493)) ([8e65b48](https://github.com/PostHog/context-mill/commit/8e65b4829366007f9b29381410c2b0f05fd65610))
* **skills:** use a token and host the calling tool already provides ([#489](https://github.com/PostHog/context-mill/issues/489)) ([617999f](https://github.com/PostHog/context-mill/commit/617999f5b27284efcabe691be919ee5f76dad6cc))

## [1.62.0](https://github.com/PostHog/context-mill/compare/v1.61.1...v1.62.0) (2026-11-10)


### Features

* **agents:** add support flow for wizard support ([#498](https://github.com/PostHog/context-mill/issues/498)) ([ddb882b](https://github.com/PostHog/context-mill/commit/ddb882bc18b079cae595f607c028b119a52b6d43))
* **evals:** add Gauge evals for the omnibus install skills ([#490](https://github.com/PostHog/context-mill/issues/490)) ([229ae13](https://github.com/PostHog/context-mill/commit/229ae13249953c873bc2ee7f7d88cd8b154112e4))


### Bug Fixes

* **self-driving:** stop quoting a fixed $15 per PR in the connected-tools ask ([#499](https://github.com/PostHog/context-mill/issues/499)) ([68604e8](https://github.com/PostHog/context-mill/commit/68604e8b84316fcbdab334477beab069f33180a5))

## [1.61.1](https://github.com/PostHog/context-mill/compare/v1.61.0...v1.61.1) (2026-11-07)


### Bug Fixes

* **integration-v2:** don't stop the run on a framework variant ([#482](https://github.com/PostHog/context-mill/issues/482)) ([4ced6c7](https://github.com/PostHog/context-mill/commit/4ced6c7c5ac82879507e3ae9265429448c67524f))

## [1.61.0](https://github.com/PostHog/context-mill/compare/v1.60.1...v1.61.0) (2026-11-06)


### Features

* mcp analytics default run ([#476](https://github.com/PostHog/context-mill/issues/476)) ([eaffbc1](https://github.com/PostHog/context-mill/commit/eaffbc1030c76668ea3779d2e359dce52e465eec))

## [1.60.1](https://github.com/PostHog/context-mill/compare/v1.60.0...v1.60.1) (2026-11-05)


### Bug Fixes

* **integration-v2:** bound review checks without skipping typechecking ([#470](https://github.com/PostHog/context-mill/issues/470)) ([52b72a0](https://github.com/PostHog/context-mill/commit/52b72a00091cffe59467e1ab7f4720054cc8e0c6))

## [1.60.0](https://github.com/PostHog/context-mill/compare/v1.59.0...v1.60.0) (2026-11-05)


### Features

* **data-warehouse-destination:** add the warehouse destination setup skill ([#457](https://github.com/PostHog/context-mill/issues/457)) ([61a6f75](https://github.com/PostHog/context-mill/commit/61a6f750d0613daf19434b2b1a2864c27a6983b7))
* **mcp-analytics:** add Go, Ruby, and Rust to the skill ([#419](https://github.com/PostHog/context-mill/issues/419)) ([1601f41](https://github.com/PostHog/context-mill/commit/1601f412077d7abcfd0fcef95520c05abb8b88d4))
* **replay-vision:** fit scanner filters to volume and rework default scanners ([#449](https://github.com/PostHog/context-mill/issues/449)) ([ba6e2f2](https://github.com/PostHog/context-mill/commit/ba6e2f253c3e078282f1c323a009268d135365bc))


### Bug Fixes

* **error-tracking:** allow the Next.js 14 instrumentation flag, keep existing inits ([#446](https://github.com/PostHog/context-mill/issues/446)) ([6fc01bd](https://github.com/PostHog/context-mill/commit/6fc01bd58f883533a3dddec3660243e16df347e9))
* **error-tracking:** init the Next.js browser SDK at the top level of instrumentation-client.ts ([#443](https://github.com/PostHog/context-mill/issues/443)) ([148f9b8](https://github.com/PostHog/context-mill/commit/148f9b831ff753bf9bd07cb1139c97ef29c8a8ed))
* **mcp-analytics:** keep go build from dropping a binary in the project ([#458](https://github.com/PostHog/context-mill/issues/458)) ([3464174](https://github.com/PostHog/context-mill/commit/3464174f116fce985c893b157a497a3d4046b6a8))
* **replay-vision:** say when replay is off or the change needs a deploy ([#448](https://github.com/PostHog/context-mill/issues/448)) ([dfabd13](https://github.com/PostHog/context-mill/commit/dfabd13a6171693a2b058eb3bd013a7403fee84d))

## [1.59.0](https://github.com/PostHog/context-mill/compare/v1.58.0...v1.59.0) (2026-10-27)


### Features

* **skills:** add instrument-tracing skill ([#439](https://github.com/PostHog/context-mill/issues/439)) ([535aac8](https://github.com/PostHog/context-mill/commit/535aac808c70477ce107146e171ebbcd7423abf0))


### Bug Fixes

* **error-tracking:** explain the source maps key prompt and link the key page ([#442](https://github.com/PostHog/context-mill/issues/442)) ([c88b09c](https://github.com/PostHog/context-mill/commit/c88b09c4ef5ae20d36441a495066fd1cdcc59df8))
* **integration-v2-warehouse:** connect sources through the secure connect link ([#441](https://github.com/PostHog/context-mill/issues/441)) ([016bf47](https://github.com/PostHog/context-mill/commit/016bf4713d12457dc9edfeecda39c3b041c4ff67))
* **python:** use the framework integrations for exception capture ([#437](https://github.com/PostHog/context-mill/issues/437)) ([e141fc6](https://github.com/PostHog/context-mill/commit/e141fc6c8d2a6279bbdd93a01ed90d92357ef9d0))

## [1.58.0](https://github.com/PostHog/context-mill/compare/v1.57.0...v1.58.0) (2026-10-19)


### Features

* **error-tracking:** build during the run and verify before the report ([#424](https://github.com/PostHog/context-mill/issues/424)) ([480834b](https://github.com/PostHog/context-mill/commit/480834bd7a09eaa10dddf45207311f52655448ef))

## [1.57.0](https://github.com/PostHog/context-mill/compare/v1.56.0...v1.57.0) (2026-10-14)


### Features

* **feature-flags:** add the feature-flags orchestrator agents ([#428](https://github.com/PostHog/context-mill/issues/428)) ([705c0c5](https://github.com/PostHog/context-mill/commit/705c0c5f79bd800dccb32911845dbfad68edbfe7))


### Bug Fixes

* **docs:** repoint example-app paths after the examples/basics move ([#311](https://github.com/PostHog/context-mill/issues/311)) ([85f1c48](https://github.com/PostHog/context-mill/commit/85f1c484aa9262ba2ad64e26bcf90698077655b4))

## [1.56.0](https://github.com/PostHog/context-mill/compare/v1.55.0...v1.56.0) (2026-10-12)


### Features

* **error-tracking:** link Python, Ruby and PHP deploys to releases ([#416](https://github.com/PostHog/context-mill/issues/416)) ([79c2dc5](https://github.com/PostHog/context-mill/commit/79c2dc57db2c748733178c48ebee3b2240fdc25b))
* **feature-flags:** add the feature-flags step skill for the wizard ([#405](https://github.com/PostHog/context-mill/issues/405)) ([d82893d](https://github.com/PostHog/context-mill/commit/d82893da8ae603be0da103482133b253e6e1fb01))


### Bug Fixes

* **error-tracking:** hand off a missing .env loader instead of wiring one ([#408](https://github.com/PostHog/context-mill/issues/408)) ([63b95aa](https://github.com/PostHog/context-mill/commit/63b95aaf8329560f760f3de9b6ec3c73405cfbbd))
* **integration-v2:** let publish_handoff create the report notebook ([#423](https://github.com/PostHog/context-mill/issues/423)) ([52283a8](https://github.com/PostHog/context-mill/commit/52283a8ccd3f700fc7da0f9fee34bfeec20f0b53))
* **mobile:** use projectToken instead of deprecated apiKey ([#425](https://github.com/PostHog/context-mill/issues/425)) ([e53674d](https://github.com/PostHog/context-mill/commit/e53674dec525e3865d6c9e14404bd4824d09e2ac))
* **self-driving:** create custom scouts with scout-create, not skill-create ([#411](https://github.com/PostHog/context-mill/issues/411)) ([88504eb](https://github.com/PostHog/context-mill/commit/88504eb41858e092a35a59608ed3ddf84e512579))
* **self-driving:** enable Logs and Endpoints signal sources in setup ([#412](https://github.com/PostHog/context-mill/issues/412)) ([cef60c1](https://github.com/PostHog/context-mill/commit/cef60c11a35cd4df4e14c4715128fdfdce3d04a1))
* **self-driving:** honor the enabled-scout cap when sizing the troop ([#414](https://github.com/PostHog/context-mill/issues/414)) ([001831b](https://github.com/PostHog/context-mill/commit/001831b89e0558e7de334f690591878e429ad6d7))
* **self-driving:** keep a paused operational scout paused on rerun ([#415](https://github.com/PostHog/context-mill/issues/415)) ([679c57b](https://github.com/PostHog/context-mill/commit/679c57b6163b60eadb1fc82fb2a29db5a9fc0d55))
* **self-driving:** keep operational scouts enabled during troop tuning ([#410](https://github.com/PostHog/context-mill/issues/410)) ([b162850](https://github.com/PostHog/context-mill/commit/b1628502db9df9336b47d23797ac8d7e4186bb0d))
* **skills:** route the kmp variants to wizard framework detection ([#420](https://github.com/PostHog/context-mill/issues/420)) ([5a6b54e](https://github.com/PostHog/context-mill/commit/5a6b54ea2a7f8c69c5fd15e5b6bd1f70239ba903))

## [1.55.0](https://github.com/PostHog/context-mill/compare/v1.54.1...v1.55.0) (2026-09-23)


### Features

* add AIO and Logs to default Wizard runs ([#390](https://github.com/PostHog/context-mill/issues/390)) ([e241288](https://github.com/PostHog/context-mill/commit/e2412880ed66314c50f57966ac79139af98338ae))
* **self-driving:** ask which Linear teams self-driving reads ([#396](https://github.com/PostHog/context-mill/issues/396)) ([4d592e3](https://github.com/PostHog/context-mill/commit/4d592e36f7d4df2b2dec3b9f0a6c6b59e723d4b9))


### Bug Fixes

* **data-warehouse-source:** name Stripe's restricted-key scopes and link the docs ([#392](https://github.com/PostHog/context-mill/issues/392)) ([9171bdb](https://github.com/PostHog/context-mill/commit/9171bdbf5e084ae0f59e96c0f1fb60a13085b38d))

## [1.54.1](https://github.com/PostHog/context-mill/compare/v1.54.0...v1.54.1) (2026-09-18)


### Bug Fixes

* **audit:** seed the ledger in each narrow audit skill ([#400](https://github.com/PostHog/context-mill/issues/400)) ([5da51c3](https://github.com/PostHog/context-mill/commit/5da51c32531ecd87f12caf91b082319da0eed41b))

## [1.54.0](https://github.com/PostHog/context-mill/compare/v1.53.0...v1.54.0) (2026-09-17)


### Features

* **skills:** add tracing skill family ([#391](https://github.com/PostHog/context-mill/issues/391)) ([aa2d54a](https://github.com/PostHog/context-mill/commit/aa2d54a1fd06f8bb0ec2c135a2adebd18be6c607))

## [1.53.0](https://github.com/PostHog/context-mill/compare/v1.52.0...v1.53.0) (2026-09-15)


### Features

* **agents:** add the error-tracking orchestrator flow ([#393](https://github.com/PostHog/context-mill/issues/393)) ([3859545](https://github.com/PostHog/context-mill/commit/38595456f68a95bdb810a7b269005d36b2ac69f7))


### Bug Fixes

* **ci:** auth warlock triage with the CI gateway token file ([#395](https://github.com/PostHog/context-mill/issues/395)) ([fc795b5](https://github.com/PostHog/context-mill/commit/fc795b5144dca960a18b29bfec190a76267e7da3))

## [1.52.0](https://github.com/PostHog/context-mill/compare/v1.51.0...v1.52.0) (2026-09-09)


### Features

* **mcp:** teach wizard modern capture support ([#372](https://github.com/PostHog/context-mill/issues/372)) ([f8f89ca](https://github.com/PostHog/context-mill/commit/f8f89ca9f2165ccc319212c9089b9cefefb7a148))


### Bug Fixes

* **agents:** use allowed wizard models ([#389](https://github.com/PostHog/context-mill/issues/389)) ([9574858](https://github.com/PostHog/context-mill/commit/9574858256d3325ecc9c53fac733e47581add371))
* **integration:** initialize snippets with read-only toString ([#382](https://github.com/PostHog/context-mill/issues/382)) ([6149f9d](https://github.com/PostHog/context-mill/commit/6149f9d654affa4bf5ce5d1f716e003295a53d9e))
* **self-driving:** scout-gate source is on by default — align step 4 with the inbox-source-configs-create contract ([#369](https://github.com/PostHog/context-mill/issues/369)) ([706a8d3](https://github.com/PostHog/context-mill/commit/706a8d3ca73465b293c1c2ef61e82acfa17790dc))

## [1.51.0](https://github.com/PostHog/context-mill/compare/v1.50.0...v1.51.0) (2026-09-03)


### Features

* add google-adk variant to ai-observability skill ([c21ab41](https://github.com/PostHog/context-mill/commit/c21ab41ddc294ef54c8b73f2d223c3c86a5d1422))
* **skills:** route Go projects to the OpenTelemetry AIO variant ([61565ef](https://github.com/PostHog/context-mill/commit/61565efd755368181a20e553c29388ee294bdf4a))

## [1.50.0](https://github.com/PostHog/context-mill/compare/v1.49.1...v1.50.0) (2026-09-01)


### Features

* **self-driving:** drop the in-run GitHub gate ([6156694](https://github.com/PostHog/context-mill/commit/61566946bd430c9003766aadb06d104dd899a0af))
* **self-driving:** drop the in-run GitHub gate ([d0a0e61](https://github.com/PostHog/context-mill/commit/d0a0e610e5c2b85478ccf340928841da00476046))
* **skills:** add instrument-metrics skill family ([6cd6522](https://github.com/PostHog/context-mill/commit/6cd65228d9a8049a29e43c96c0a3a7cbbbcae220))
* **skills:** give the omnibus skill the full metrics doc set ([c47432c](https://github.com/PostHog/context-mill/commit/c47432c4f0c976d0ee7dd9bbcb721f2d05ededf2))
* **wizard-ci:** let a PR comment pin the wizard ref ([6d791cf](https://github.com/PostHog/context-mill/commit/6d791cfa6570b6b190d5df18d64fdd2de3171fdc))
* **wizard-ci:** let a PR comment pin the wizard ref ([a4aa53e](https://github.com/PostHog/context-mill/commit/a4aa53e596beb288efbff3cc851c2ccf2ab56fd6))


### Bug Fixes

* **skills:** pin dependency installs to latest, write one credential set ([#368](https://github.com/PostHog/context-mill/issues/368)) ([59ca667](https://github.com/PostHog/context-mill/commit/59ca66799cf4a2856ac5edf3b65f1ee2131a95cf))
* **skills:** stop self-driving enabling the retired replay source ([a528e96](https://github.com/PostHog/context-mill/commit/a528e968ca6b58352e2556e5114a386d3156b69b))
* **skills:** stop self-driving enabling the retired replay source ([4eadd62](https://github.com/PostHog/context-mill/commit/4eadd62e069a1c8513346b42649f99ae11f0281d))

## [1.49.1](https://github.com/PostHog/context-mill/compare/v1.49.0...v1.49.1) (2026-08-26)


### Bug Fixes

* **build:** skip .nuxt, .output, and sourcemaps in example processing ([4c106ec](https://github.com/PostHog/context-mill/commit/4c106ec69552c15b7c50df36b07b5bf462ac936c))
* **build:** skip .nuxt, .output, and sourcemaps in example processing ([b5166e7](https://github.com/PostHog/context-mill/commit/b5166e7daee188704e877f45106731efb37a177d))
* **data-warehouse-source:** tell the agent to scan every .env file ([163fade](https://github.com/PostHog/context-mill/commit/163fadec3bb82a134ce72cfa88c15f5207fc344f))
* **data-warehouse-source:** tell the agent to scan every .env file ([e7fb5ce](https://github.com/PostHog/context-mill/commit/e7fb5ce2a0418648d5a84b4c8ca6f3cc0dc1d205))
* **integration-v2-warehouse:** port the check_env_keys project-wide scan guidance ([83b0e87](https://github.com/PostHog/context-mill/commit/83b0e8751569bcb4e5e22d4d4efe19db63230f62))
* **warehouse-skills:** point Supabase at its own source type, not Postgres ([0d0c938](https://github.com/PostHog/context-mill/commit/0d0c9381866be8fb4c97aed33af7f21b54120f57))
* **warehouse-skills:** port the env-key fix to the seeded skill, correct Supabase, warn on label vs kind ([3610107](https://github.com/PostHog/context-mill/commit/361010702d6c9a8f8b9ee62d31c4889137072ebe))
* **warehouse-skills:** warn that the label is not a valid source_type ([32e8ce0](https://github.com/PostHog/context-mill/commit/32e8ce05b1d9599cfafa3fd76e309c4f3ae43150))
* **warehouse:** ask once per source, and report what was actually created ([836f7a3](https://github.com/PostHog/context-mill/commit/836f7a301b403e267f8f9cee7a697f6a15e23ac9))
* **warehouse:** ask once per source, and report what was actually created ([d61f300](https://github.com/PostHog/context-mill/commit/d61f3007a78032ac2d530c658fca3897e4af77e0))

## [1.49.0](https://github.com/PostHog/context-mill/compare/v1.48.0...v1.49.0) (2026-08-24)


### Features

* **build:** variants declare the frameworks they serve — one menu entry per framework ([e9b0aca](https://github.com/PostHog/context-mill/commit/e9b0aca89f11fcad91b4943f4d3b1a5d6c40294b))
* **integration:** add Java (Spring Boot) as a full example-based variant ([#270](https://github.com/PostHog/context-mill/issues/270)) ([7ab67b4](https://github.com/PostHog/context-mill/commit/7ab67b4af60a8e769ffc349fc7b768e1e7cd47f0))
* **integration:** add Rust as a full example-based variant ([#269](https://github.com/PostHog/context-mill/issues/269)) ([716684b](https://github.com/PostHog/context-mill/commit/716684bcaad849baa101d140081e2657761a3dcb))
* **integration:** make Elixir a full example-based variant ([#268](https://github.com/PostHog/context-mill/issues/268)) ([86619ad](https://github.com/PostHog/context-mill/commit/86619ad9a84441a1f1eec20abdb01e96ca431644))
* **integration:** make Go a full example-based variant ([#267](https://github.com/PostHog/context-mill/issues/267)) ([d2896b8](https://github.com/PostHog/context-mill/commit/d2896b89aefdd294ee7c39210eeb0863ae0c08f4))
* **mcp-analytics:** detect and instrument MCP TypeScript SDK v2 servers ([c27f00a](https://github.com/PostHog/context-mill/commit/c27f00a767b49c23dd60ae2171729882c6c7ec82))
* **metrics:** orchestrator flow — verify the SDK before instrumenting ([3dca124](https://github.com/PostHog/context-mill/commit/3dca1245bc56ca389b0aec92498622d08d7cf129))
* **metrics:** orchestrator flow — verify the SDK before instrumenting ([3545b0f](https://github.com/PostHog/context-mill/commit/3545b0f9c2aa007dd27ba752f605ef5cf2e09955))
* **metrics:** seed fans out one verify→instrument chain per service — monorepo-aware, parallel chains ([223b229](https://github.com/PostHog/context-mill/commit/223b229e07bcca85f6533a2ce37b853f9726dc5e))
* **metrics:** seed picks the skill variant and hands it to tasks as input ([50b9342](https://github.com/PostHog/context-mill/commit/50b93426dfa8401deec55fc9be8d4373f1e67bf1))
* **skills:** add metrics skill family (posthog.metrics) ([f57b7d9](https://github.com/PostHog/context-mill/commit/f57b7d9b95e101d4e263054ae8277fd924983b11))


### Bug Fixes

* **integration-v2:** make step prose platform-aware instead of web-shaped ([9f35f18](https://github.com/PostHog/context-mill/commit/9f35f182c18aa932e32df5d12658c141f5b7f089))
* **metrics:** report mirrors into a PostHog notebook like integration-v2 — no report file ([6bbc198](https://github.com/PostHog/context-mill/commit/6bbc1985396cf21ce296d4363f1ae05fa7925012))
* **metrics:** report task writes posthog-metrics-report.md like replay-vision — outro has a file to show ([bdd2a5e](https://github.com/PostHog/context-mill/commit/bdd2a5ee168ee244d207e54185926405c3c52f39))
* **metrics:** seed manifest sweep is mechanical — one find per pattern, every ecosystem ([956bbf0](https://github.com/PostHog/context-mill/commit/956bbf0b747bc228bf926e9ac41b2870ebf4c47f))
* **metrics:** seed maps every manifest ecosystem — a python worker inside an npm workspace gets its chain ([45388be](https://github.com/PostHog/context-mill/commit/45388be67c703d45701707e5c3e56c7c273b939d))
* **metrics:** tasks declare the metrics skill — the seed's pick pins the variant, not an install_skill call ([5e06f15](https://github.com/PostHog/context-mill/commit/5e06f1588290b128a2687188065215a4fdea224d))
* **metrics:** verify-sdk at sol-medium, report on luna like the integration report ([cb931da](https://github.com/PostHog/context-mill/commit/cb931da6da838c3a06104ca12d0046bfcd081cbd))
* **notebooks:** sweep dead notebook tool names for the live markdown-native API ([1fd70df](https://github.com/PostHog/context-mill/commit/1fd70dfe7a9f21be3d78b7459175cfa21ac1b3eb))
* **rust:** flush and shutdown are unconditional, not gated on an existing shutdown path ([fe6959d](https://github.com/PostHog/context-mill/commit/fe6959d9e520580c5ff92f0fc31fc2918d0773f8))
* **rust:** flush and shutdown are unconditional, not gated on an existing shutdown path ([47a0db5](https://github.com/PostHog/context-mill/commit/47a0db5702521e87bc7b9438161e600b478837ed))


### Reverts

* **metrics:** keep the five platform variants — tasks pull the matching one themselves ([9a3e880](https://github.com/PostHog/context-mill/commit/9a3e8805c2aef87eeaca277de750eaf4d4b80adb))

## [1.48.0](https://github.com/PostHog/context-mill/compare/v1.47.0...v1.48.0) (2026-08-20)


### Features

* **replay-vision:** customize the scanner briefs per app and share them with self-driving ([13e63c4](https://github.com/PostHog/context-mill/commit/13e63c4844d806d19ea1956ac2613cc8f18530af))
* **replay-vision:** customize the three scanners per app instead of adding more ([aaa5c44](https://github.com/PostHog/context-mill/commit/aaa5c44fd13e5a2d509d95c6a957788f41ca1ca4))


### Bug Fixes

* allow the report task to write its report file ([37232bf](https://github.com/PostHog/context-mill/commit/37232bf667fc5b75e529f7e1baf73184c5d1233a))
* report task writes posthog-replay-vision-report.md like the linear arm ([6dead5f](https://github.com/PostHog/context-mill/commit/6dead5f89bfc4d1c67d1c02c2f75904acccf4726))

## [1.47.0](https://github.com/PostHog/context-mill/compare/v1.46.1...v1.47.0) (2026-08-19)


### Features

* **replay-vision:** orchestrator flow and scanner step-skills ([3f9cd79](https://github.com/PostHog/context-mill/commit/3f9cd79f89ba612de3c96ee89ecb5cef05d10394))
* **skills:** add replay-vision wizard command ([1dcc90e](https://github.com/PostHog/context-mill/commit/1dcc90e5f5e32160a869e783db68e7a88ad8be87))

## [1.46.1](https://github.com/PostHog/context-mill/compare/v1.46.0...v1.46.1) (2026-08-18)


### Bug Fixes

* **integration-v2:** batch warehouse credential asks across sources ([9e5b5c0](https://github.com/PostHog/context-mill/commit/9e5b5c0c56a8e8aebc906ed06f3bdedb5fe52ee3))
* **integration-v2:** batch warehouse credential asks across sources ([e850016](https://github.com/PostHog/context-mill/commit/e85001655bc9f2da4251c2cfe68f915b4bad84db))
* **integration-v2:** build warehouse deep links from the app host ([56c583a](https://github.com/PostHog/context-mill/commit/56c583a031e300faf7712e1dd6505356afa9be99))
* **integration-v2:** build warehouse deep links from the app host ([bb52957](https://github.com/PostHog/context-mill/commit/bb52957510ff7be8dcada37c79018ad9f43bd59b))
* **integration-v2:** create SaaS sources via the one-step setup tool ([99f36c0](https://github.com/PostHog/context-mill/commit/99f36c0ecf67af08f315d89e36f01d20cf672c72))
* **integration-v2:** create SaaS sources via the one-step setup tool ([bc5bf3d](https://github.com/PostHog/context-mill/commit/bc5bf3d6b585a5cc70a38ea6c91cedbefe84a6ff))
* **integration-v2:** scope warehouse discovery to the user's schema ([11d8f99](https://github.com/PostHog/context-mill/commit/11d8f991f264aab9c649fcab52752d317036e299))
* **integration-v2:** scope warehouse discovery to the user's schema ([ef05ea7](https://github.com/PostHog/context-mill/commit/ef05ea74e0913d1bbcb435700525e816f3b7a99a))

## [1.46.0](https://github.com/PostHog/context-mill/compare/v1.45.0...v1.46.0) (2026-08-12)


### Features

* **integration-v2:** warehouse agent and skill for the orchestrator's optional data-source task ([fdc7872](https://github.com/PostHog/context-mill/commit/fdc787245f4fa9f7bf862f56e72aaba026139323))
* **integration-v2:** warehouse agent, skill, and sink guard for runner-seeded tasks ([8dbb1df](https://github.com/PostHog/context-mill/commit/8dbb1dfd9b8620f613956d36cc1d9b91b8a4998d))

## [1.45.0](https://github.com/PostHog/context-mill/compare/v1.44.0...v1.45.0) (2026-08-07)


### Features

* declare desktop skill distribution in the manifest ([9b953db](https://github.com/PostHog/context-mill/commit/9b953db8bd8033ade7f80deca3c7dc6f692e5082))


### Bug Fixes

* expose product tours skill across consumers ([8c7f435](https://github.com/PostHog/context-mill/commit/8c7f4352b09663cbfbd8a491653e75abc1de86c6))
* expose product tours skill across consumers ([284348e](https://github.com/PostHog/context-mill/commit/284348ecef79cbfbd8d50430bc0eb39297dbad81))


### Reverts

* remove desktop distribution metadata ([7b43e56](https://github.com/PostHog/context-mill/commit/7b43e567b03e273b4bdd73f7d8028f2eaaca6a39))

## [1.44.0](https://github.com/PostHog/context-mill/compare/v1.43.1...v1.44.0) (2026-08-06)


### Features

* **audit:** read PostHog's live data as a step in the comprehensive audit ([be14887](https://github.com/PostHog/context-mill/commit/be148870a66e913c05c58c61007dfbc5062786bf))
* **audit:** read PostHog's live data as a step in the comprehensive audit ([19ea34e](https://github.com/PostHog/context-mill/commit/19ea34eb6a7945a9a1d6ac73160d28b4203c28c1))
* **self-driving:** Replay Vision scanners as step 6c ([#313](https://github.com/PostHog/context-mill/issues/313)) ([56ade12](https://github.com/PostHog/context-mill/commit/56ade125205ae05a544793a70e0fcbf0f82324f5))

## [1.43.1](https://github.com/PostHog/context-mill/compare/v1.43.0...v1.43.1) (2026-08-05)


### Bug Fixes

* **ai-observability:** keep .env.example out of .gitignore ([454f5f1](https://github.com/PostHog/context-mill/commit/454f5f1bbfb2e203eda035e282344c85cf52b55a))
* **ai-observability:** keep .env.example out of .gitignore ([a8c1d54](https://github.com/PostHog/context-mill/commit/a8c1d54e8eab531ef5955b8f2913e59ff31909df))

## [1.43.0](https://github.com/PostHog/context-mill/compare/v1.42.1...v1.43.0) (2026-08-05)


### Features

* **ai-observability:** rebuild the skill around the SDK wrapper and the session tree ([3b0d5ba](https://github.com/PostHog/context-mill/commit/3b0d5ba5b599353ce384cfc9a7e5bf196a58aa7b))


### Bug Fixes

* **ci:** address review of the signed-commit swap ([e234269](https://github.com/PostHog/context-mill/commit/e234269c672fa98956e90bda2afe92c7af5f860a))
* **ci:** sign the commits this workflow creates ([329044a](https://github.com/PostHog/context-mill/commit/329044ad844237e3389d3287187561865b942df1))
* **ci:** sign the commits this workflow creates ([0cb32fe](https://github.com/PostHog/context-mill/commit/0cb32fe87241cd8c9b50f93a57192076aa096cb4))

## [1.42.1](https://github.com/PostHog/context-mill/compare/v1.42.0...v1.42.1) (2026-08-04)


### Bug Fixes

* **wizard:** Whack a mole part 6: move the luna-low tasks to terra-low ([36d795d](https://github.com/PostHog/context-mill/commit/36d795dad3ae50ec30afba504b6a29280e03aaff))

## [1.42.0](https://github.com/PostHog/context-mill/compare/v1.41.0...v1.42.0) (2026-08-04)


### Features

* **integration:** add Flutter burrito example app ([13b226a](https://github.com/PostHog/context-mill/commit/13b226a58e7b4639c0ee17585cfd006f61f7a4f6))


### Bug Fixes

* don't include component in release tag ([b40e047](https://github.com/PostHog/context-mill/commit/b40e0470ef385c828fd2ef63ced91af090a035d1))
* **wizard:** Whack a mole part 4: align init token rule with the commandments' no-env exception ([ff8f38a](https://github.com/PostHog/context-mill/commit/ff8f38a2db2cff0e384c20f5cff16fc503c1970f))
