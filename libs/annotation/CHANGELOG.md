# Changelog

This file was generated using [@jscutlery/semver](https://github.com/jscutlery/semver).

# [2.1.0](https://github.com/IPS-LMU/octra/compare/annotation-2.0.2...annotation-2.1.0) (2026-12-14)

### Bug Fixes

* **annotation:** duplicated levels share item IDs with new segments ([5411c21](https://github.com/IPS-LMU/octra/commit/5411c21255e34f26a4b166ec45583546da9e6f38))
* **annotation:** Whisper import drops overlapping and rounded segments ([a2070e2](https://github.com/IPS-LMU/octra/commit/a2070e27790e786de624dc10df7546fd05ead479))

### Features

* **ngx-components:** video-player for embedding online videos depending on the selected language ([0468777](https://github.com/IPS-LMU/octra/commit/0468777684f2ff94951b3893843c6705c8f9a302))

## [2.0.2](https://github.com/IPS-LMU/octra/compare/annotation-2.0.1...annotation-2.0.2) (2026-10-09)

### Bug Fixes

* **annotation:** loading SRT in online mode blocked by ELAN-Converter ([d6e4a27](https://github.com/IPS-LMU/octra/commit/d6e4a272c8d53453e93bcb3aeab794a31ed5ba92))

## [2.0.1](https://github.com/IPS-LMU/octra/compare/annotation-2.0.0...annotation-2.0.1) (2026-10-06)

### Bug Fixes

* **annotation:** SRT and WebVTTConverter don't combine segments using threshold properly ([bdfa8ed](https://github.com/IPS-LMU/octra/commit/bdfa8edbdab9b7d62b0a7bae655072fd4eae609e))

# [2.0.0](https://github.com/IPS-LMU/octra/compare/annotation-1.3.6...annotation-2.0.0) (2026-09-30)

### Bug Fixes

* **annotation:** SRTConverter strips part of speaker label on import. ([a459582](https://github.com/IPS-LMU/octra/commit/a45958236739916dfe60a6ebdc26e75591740da4))
* **ngx-components:** octra fails to open annotation on invalid boundaries ([9d637c7](https://github.com/IPS-LMU/octra/commit/9d637c7bc3037068ccb59852372b6c503bfe6992))

### Features

* **annotation:** converters like SRT now support export options using JSON schema ([eb7ead8](https://github.com/IPS-LMU/octra/commit/eb7ead8c890038f0990171da093ba10686fd6088))
* **octra:** new editor - Matrix-Editor ([4715bfb](https://github.com/IPS-LMU/octra/commit/4715bfbe91dd37336446efc6f917b97748427cc2))

### BREAKING CHANGES

* **annotation:** declaration for export method changed
* **octra:** The Linear-Editor is dicontinued and removed from the set of supported editors

## [1.3.6](https://github.com/IPS-LMU/octra/compare/annotation-1.3.5...annotation-1.3.6) (2026-03-05)


### Bug Fixes

* **octra:** SRTConverter creates infinite loop trying to combine segments with same speakers ([86a11d4](https://github.com/IPS-LMU/octra/commit/86a11d46a9d8c672573ec0f3ed79f9435e92ff53))



## [1.3.5](https://github.com/IPS-LMU/octra/compare/annotation-1.3.4...annotation-1.3.5) (2026-01-28)


### Bug Fixes

* **annotation:** invalid peer dependency for octra/utilities ([0850b66](https://github.com/IPS-LMU/octra/commit/0850b66c2cd95bc15ecb08875f058e2847e1e62c))



## [1.3.4](https://github.com/IPS-LMU/octra/compare/annotation-1.3.3...annotation-1.3.4) (2026-01-28)


### Bug Fixes

* **annotation:** SRTConverter doesn't cleanup annotation on import properly ([76efb24](https://github.com/IPS-LMU/octra/commit/76efb242aae07a60468ea51bddead8f9813ca70c))
* **octra:** importing SRT format from Online or URL mode does not include importOptions ([657af6d](https://github.com/IPS-LMU/octra/commit/657af6d430f48a00d10ae5e27a0dc8b5710827d9))


### Features

* **octra): feat(octra:** phonetic annotation with the Emu-webApp as 4th editor ([c93f1be](https://github.com/IPS-LMU/octra/commit/c93f1be66e08f55948ff7ccd26e49dbf3c0db825))



## [1.3.3](https://github.com/IPS-LMU/octra/compare/annotation-1.3.2...annotation-1.3.3) (2025-10-21)


### Bug Fixes

* **annotation:** SRTConverter import fails on invalid timestamps ([88f8305](https://github.com/IPS-LMU/octra/commit/88f8305c34870f9cb14f8b11aac27f2ea34d3de1))



## [1.3.2](https://github.com/IPS-LMU/octra/compare/annotation-1.3.1...annotation-1.3.2) (2025-10-20)


### Bug Fixes

* **annotation:** PartiturConverter import fails if no SPK and TRN available ([1e37580](https://github.com/IPS-LMU/octra/commit/1e37580cbadd6272c22099be920fa3c8a53c1060))



## [1.3.1](https://github.com/IPS-LMU/octra/compare/annotation-1.3.0...annotation-1.3.1) (2025-10-17)


### Bug Fixes

* **annotation:** PartiturConverter does not handle combination of TRN and SPK ([5c9a006](https://github.com/IPS-LMU/octra/commit/5c9a0068f5cb2b5b00bece87a6d2ebac93ee07b5))



# [1.3.0](https://github.com/IPS-LMU/octra/compare/annotation-1.2.2...annotation-1.3.0) (2025-10-17)


### Bug Fixes

* **annotation:** srt converter adds brackets to all speaker labels ([14306b0](https://github.com/IPS-LMU/octra/commit/14306b0097c24cadf94e70528419ad70038ce44c))


### Features

* **annotation:** PartiturConverter now supports WOR in combination with SPK tiers ([1b8edc8](https://github.com/IPS-LMU/octra/commit/1b8edc854d4afbe82963db66104ea2a444fc17e1))
* **octra:** new tool: search & replace ([739eac2](https://github.com/IPS-LMU/octra/commit/739eac2d2f5df23c1e2069a6d264e7ac0252a783))



## [1.2.2](https://github.com/IPS-LMU/octra/compare/annotation-1.2.1...annotation-1.2.2) (2025-08-01)


### Bug Fixes

* **annotation:** AnnotJSONConverter exports AnnotJSON with additional fields ([65b0e11](https://github.com/IPS-LMU/octra/commit/65b0e117d7814110f81abd00b4f19455c2bd411c))



## [1.2.1](https://github.com/IPS-LMU/octra/compare/annotation-1.2.0...annotation-1.2.1) (2025-07-28)


### Bug Fixes

* **octra:** PraatTableConverter loaded as plain text in URL mode ([d6d882a](https://github.com/IPS-LMU/octra/commit/d6d882a3fb49db6fca44c050c779d64a41a3978f))


### Features

* **octra:** continue paused tasks later ([276b9f4](https://github.com/IPS-LMU/octra/commit/276b9f46620983cf5e26e7431fb9a1d7cd560b1f))



# [1.2.0](https://github.com/IPS-LMU/octra/compare/annotation-1.1.1...annotation-1.2.0) (2025-06-24)


### Features

* **annotation:** PartiturConverter now supports SPK labels ([21f9ae0](https://github.com/IPS-LMU/octra/commit/21f9ae0708d5786fd368c373e5e5e102443cfc41))



## [1.1.1](https://github.com/IPS-LMU/octra/compare/annotation-1.1.0...annotation-1.1.1) (2025-04-02)



# [1.1.0](https://github.com/IPS-LMU/octra/compare/annotation-1.0.0...annotation-1.1.0) (2025-03-05)

### Bug Fixes

- **annotation:** PraatTableConverter does not import empty units properly ([41c1b96](https://github.com/IPS-LMU/octra/commit/41c1b96601b4cbb002f101a56ece4d7e0e51b007))
- **annotation:** PraatTextgridConverter should not need equal file names ([4e4c2e4](https://github.com/IPS-LMU/octra/commit/4e4c2e40a62d29be9f53199a05902cfff5e3a080))
- **ngx-components:** magnifier not working properly ([3d92813](https://github.com/IPS-LMU/octra/commit/3d928137a9afcb285477dc13e6b0310d17d7b01f))

### Features

- **annotation:** TextConverter imports/exports timestamps with ">" instead of "/>" ([0f58bd7](https://github.com/IPS-LMU/octra/commit/0f58bd7c2ea3a8dd8360e15f7333abd8791e9fa4))

# [1.0.0](https://github.com/IPS-LMU/octra/compare/annotation-0.1.17...annotation-1.0.0) (2025-01-13)

### Bug Fixes

- **annotation:** SRT converter combines same speaker units incorrectly ([16806e1](https://github.com/IPS-LMU/octra/commit/16806e1138c714b8bfd26305cabd2e1da4b16120))
- **octra:** visible escape codes on shortcuts modal ([e7a63fb](https://github.com/IPS-LMU/octra/commit/e7a63fb542ee0841e21ffae1cdf9704a22525b1c))

### Features

- **annotation:** more information about supported apps foreach annotation format ([1a6e192](https://github.com/IPS-LMU/octra/commit/1a6e192d30d31af4820bbbe02ebfe252c23e9bc7))
- **octra:** import options can be set in projectconfig.json for each converter ([f1addb2](https://github.com/IPS-LMU/octra/commit/f1addb2e762a5f37ab02b371dde1103168074fe6))
- **octra:** upgrade to Nx 20 incl. Angular 19 ([5850cbc](https://github.com/IPS-LMU/octra/commit/5850cbcb71a6664ca53e9a038443e913390910c3))

## [0.1.17](https://github.com/IPS-LMU/octra/compare/annotation-0.1.16...annotation-0.1.17) (2024-12-03)

### Bug Fixes

- **annotation:** srt converter identifies speaker if pattern is undefined on import ([33839c1](https://github.com/IPS-LMU/octra/commit/33839c13787881e727475e45bf0bc29d5bb476c5))
- **annotation:** SRTConverter ignores milliseconds on import ([67a1b68](https://github.com/IPS-LMU/octra/commit/67a1b6828b637046982c904b3247555b46242319))

## [0.1.16](https://github.com/IPS-LMU/octra/compare/annotation-0.1.15...annotation-0.1.16) (2024-11-18)

## [0.1.15](https://github.com/IPS-LMU/octra/compare/annotation-0.1.14...annotation-0.1.15) (2024-11-08)

### Bug Fixes

- **annotation:** speaker pattern matching not working with SRT converter ([e92e72b](https://github.com/IPS-LMU/octra/commit/e92e72b6ad38258d1717fdb4225d9cfbce964eb0))

### Features

- **octra:** new line option for text converter ([e670ad9](https://github.com/IPS-LMU/octra/commit/e670ad91fbe0414c515d34585ff2625cf2cec114))

## [0.1.14](https://github.com/IPS-LMU/octra/compare/annotation-0.1.13...annotation-0.1.14) (2024-07-29)

### Bug Fixes

- **annotation:** srt import doesn't combine units of same speaker correctly ([2f41036](https://github.com/IPS-LMU/octra/commit/2f41036a90eb756872ccc4118729f989c9910243))
- **octra:** overview can not be opened after srt import ([679fec1](https://github.com/IPS-LMU/octra/commit/679fec11d298a2998d584ed83c82fed83059f242))
- **octra:** url mode loads wrong data if logged-in in other tab ([efaa5ad](https://github.com/IPS-LMU/octra/commit/efaa5ad3fe64308f78363fd078a8d214663912a3))

### Features

- **octra:** new query param for url mode "aType" for export type ([69a9fa1](https://github.com/IPS-LMU/octra/commit/69a9fa15314e5bc304d73010693559dc605aa405))
- **octra:** SRT import with special import options ([8bd4111](https://github.com/IPS-LMU/octra/commit/8bd4111373784735ad0b7d19be016a908afea060))

## [0.1.13](https://github.com/IPS-LMU/octra/compare/annotation-0.1.12...annotation-0.1.13) (2024-03-25)

### Bug Fixes

- **annotation:** importing ELAN file fails on unknown attributes ([745a67f](https://github.com/IPS-LMU/octra/commit/745a67f356f2188b64634726c3a761e32b51134f))
- **ngx-components:** slow audio viewer ([d8e36fa](https://github.com/IPS-LMU/octra/commit/d8e36fa002b1d295b5cccc1dcd08c2fae238badb))
- **octra:** octra doesn't load IO from task_use_ouputs_from_task attribute ([3cbbb00](https://github.com/IPS-LMU/octra/commit/3cbbb004fc7c5be0827c48641dc95ea16e72c378))

### Performance Improvements

- **ngx-components:** improved drawing algorithm of audio-viewer ([eab131d](https://github.com/IPS-LMU/octra/commit/eab131dc647b8c505b45a81164b26ffe6a656564))

## [0.1.12](https://github.com/IPS-LMU/octra/compare/annotation-0.1.11...annotation-0.1.12) (2024-02-28)

### Bug Fixes

- **annotation:** full name instead of name set on AnnotJSON on format import ([0419bd4](https://github.com/IPS-LMU/octra/commit/0419bd4a21079eb2dc5e4ea617680090f0fce919))

## [0.1.11](https://github.com/IPS-LMU/octra/compare/annotation-0.1.10...annotation-0.1.11) (2024-02-28)

### Bug Fixes

- **ngx-components:** placing boundary on transcribed segment removes transcript ([5fc3cb7](https://github.com/IPS-LMU/octra/commit/5fc3cb73528084a92430164483e52304d42887f8))
- **octra:** exported files with wrong naming ([2bd0540](https://github.com/IPS-LMU/octra/commit/2bd05403b3cc8e7c1f6d7e0b647e378f2aa1996d))

### Code Refactoring

- **annotation:** getLeftSibling() and getRightSibling() now uses index as parameter ([828b984](https://github.com/IPS-LMU/octra/commit/828b984a1acd9df5bd439f0c6a16737b4482933f))

### Features

- **annotation:** fix missing segment at the end of whisper json annotation ([91d6008](https://github.com/IPS-LMU/octra/commit/91d60083f839c1578f9fc4dc572416eac6fda0e3))
- **annotation:** new converter for WhisperJSON format ([ecc0038](https://github.com/IPS-LMU/octra/commit/ecc00383e6d3f44031440fb664c7880be131fb64))

### BREAKING CHANGES

- **annotation:** check your calls of getLeftSibling() and
  getRightSibling() and change parameters to index values.

## [0.1.10](https://github.com/IPS-LMU/octra/compare/annotation-0.1.9...annotation-0.1.10) (2023-11-24)

## [0.1.9](https://github.com/IPS-LMU/octra/compare/annotation-0.1.8...annotation-0.1.9) (2023-11-23)

## [0.1.8](https://github.com/IPS-LMU/octra/compare/annotation-0.1.7...annotation-0.1.8) (2023-11-23)

### Bug Fixes

- **octra:** combination f asr & word alignment not working correctly ([1948467](https://github.com/IPS-LMU/octra/commit/194846784ec000ec745ea0e20d4d3006009bd0e5))
- **octra:** fix several issues ([1c70c48](https://github.com/IPS-LMU/octra/commit/1c70c48d58351cae4adae18e632ef9746fcd69a1))
- **octra:** local mode not working ([67c3231](https://github.com/IPS-LMU/octra/commit/67c3231986a7be83bfcd2db787d455b2f576bfdd))
- **octra:** re-authentication not working correctly ([d8aef1e](https://github.com/IPS-LMU/octra/commit/d8aef1e3d1f54aa5f7049f6787a28c8d2296f0e1))
