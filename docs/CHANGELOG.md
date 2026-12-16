## [0.11.1](https://github.com/lmco/tir/compare/v0.11.0...v0.11.1) (2026-12-15)

### Bug Fixes

* stop writing debug output and user data to the browser console ([#204](https://github.com/lmco/tir/issues/204)) ([31dd5fb](https://github.com/lmco/tir/commit/31dd5fb7e4a7e3cab1470ff89e29cf1854ffbbe4)), closes [lmco/tir#203](https://github.com/lmco/tir/issues/203)

## [0.11.0](https://github.com/lmco/tir/compare/v0.10.4...v0.11.0) (2026-12-13)

### Features

* **api:** zod request validation foundation ([#39](https://github.com/lmco/tir/issues/39)) ([71c53ae](https://github.com/lmco/tir/commit/71c53ae1760a9cc4ab70aa87970bf839ec83b0a9)), closes [lmco/tir#38](https://github.com/lmco/tir/issues/38) [lmco/tir#147](https://github.com/lmco/tir/issues/147)
* **audit:** add the audit record and write four events to it ([#66](https://github.com/lmco/tir/issues/66)) ([f9ce29b](https://github.com/lmco/tir/commit/f9ce29b1d0554cc2523ba953f2fcc36a665d6eec)), closes [lmco/tir#61](https://github.com/lmco/tir/issues/61) [lmco/tir#65](https://github.com/lmco/tir/issues/65)
* **audit:** write the remaining login, account and provider events ([#144](https://github.com/lmco/tir/issues/144)) ([7435e20](https://github.com/lmco/tir/commit/7435e203624aa2fd74e574d86bcd8a494725d182)), closes [lmco/tir#65](https://github.com/lmco/tir/issues/65)
* **auth:** add a create-accounts switch and sign in known logins with unverified addresses ([#187](https://github.com/lmco/tir/issues/187)) ([5feffd3](https://github.com/lmco/tir/commit/5feffd33626fb8952cbc3243391daaca70b38409)), closes [lmco/tir#138](https://github.com/lmco/tir/issues/138)
* **auth:** add per-user bearer API tokens ([#160](https://github.com/lmco/tir/issues/160)) ([bf1b5cb](https://github.com/lmco/tir/commit/bf1b5cbc3bc3325d157606c11e52c4fb6ce5a49c)), closes [lmco/tir#33](https://github.com/lmco/tir/issues/33)
* **auth:** connect and remove sign-ins on an account ([#183](https://github.com/lmco/tir/issues/183)) ([ac28730](https://github.com/lmco/tir/commit/ac28730293b0a93de0c293c2c58dd89877209b44)), closes [lmco/tir#137](https://github.com/lmco/tir/issues/137)
* **auth:** multi-provider authentication system ([#14](https://github.com/lmco/tir/issues/14)) ([f9fafd2](https://github.com/lmco/tir/commit/f9fafd2d35f62420b47938dd95682c639fb97fef)), closes [mitre/tir#183](https://github.com/mitre/tir/issues/183)
* **auth:** reset a sign-in that connected to the wrong login ([#193](https://github.com/lmco/tir/issues/193)) ([4306197](https://github.com/lmco/tir/commit/4306197587e15044cd9fb420eba117fcac0c8972)), closes [lmco/tir#138](https://github.com/lmco/tir/issues/138)
* **auth:** resolve logins through Identities ([#172](https://github.com/lmco/tir/issues/172)) ([63c8dc6](https://github.com/lmco/tir/commit/63c8dc6e20f6f94b56ccf21aa073b46406041d72)), closes [lmco/tir#136](https://github.com/lmco/tir/issues/136)
* **boundary:** add company and boundary favorites to the dashboard ([#16](https://github.com/lmco/tir/issues/16)) ([cc1ac87](https://github.com/lmco/tir/commit/cc1ac87f6ae4fcff3c0cb1d481d7c96400d7d35f)), closes [mitre/tir#213](https://github.com/mitre/tir/issues/213)
* **boundary:** boundary view display severity ([#9](https://github.com/lmco/tir/issues/9)) ([e1af816](https://github.com/lmco/tir/commit/e1af816b753c0640ad17260e16afcec6b322b211))
* **export:** add RMF findings and software list exports ([#19](https://github.com/lmco/tir/issues/19)) ([4e43922](https://github.com/lmco/tir/commit/4e43922a4ac8a92350f3726f02986f5590c9db85))
* **export:** add the HDF export for a boundary ([#102](https://github.com/lmco/tir/issues/102)) ([94e4945](https://github.com/lmco/tir/commit/94e494500a4aaa8ec87d68a5231e456e17eaf5ae)), closes [lmco/tir#75](https://github.com/lmco/tir/issues/75)
* **imports:** add analyze/commit workflow and update import/export handling ([#15](https://github.com/lmco/tir/issues/15)) ([48ab4d9](https://github.com/lmco/tir/commit/48ab4d9c59379f6cd1d32066e8801b447f8b8f17))
* **nessus:** collapse long CVE lists behind a toggle ([#111](https://github.com/lmco/tir/issues/111)) ([7d25c46](https://github.com/lmco/tir/commit/7d25c46acfffd70ee1340249c67adfb454ec1e37)), closes [lmco/tir#77](https://github.com/lmco/tir/issues/77)
* **sctm:** add technical assessment section to control view ([#17](https://github.com/lmco/tir/issues/17)) ([41864ee](https://github.com/lmco/tir/commit/41864ee2142cb4e92824aead41e7560e5a8b2829))
* **stig-library:** resumable tus upload with SSE progress ([#10](https://github.com/lmco/tir/issues/10)) ([893b3f4](https://github.com/lmco/tir/commit/893b3f4fd312adf73b5ea70983d141f21fff0208))
* **stig-viewer:** add severity filters and effective severity rollup ([#6](https://github.com/lmco/tir/issues/6)) ([81e19fe](https://github.com/lmco/tir/commit/81e19fe2a2612c1b749317a19b6686459bcfde37))
* **system:** add a RollupUpdate option to listsystem for polling integrations ([#115](https://github.com/lmco/tir/issues/115)) ([78b06e4](https://github.com/lmco/tir/commit/78b06e44b37b35aef10028e1d22a280d153f95cd)), closes [lmco/tir#76](https://github.com/lmco/tir/issues/76)

### Bug Fixes

* **access:** require a session and role on the config write endpoints ([#142](https://github.com/lmco/tir/issues/142)) ([a9fa95f](https://github.com/lmco/tir/commit/a9fa95f6efe85f18fc8b888f78b7bb75304078cc)), closes [lmco/tir#141](https://github.com/lmco/tir/issues/141)
* **assessment:** require a justification for a severity override ([#95](https://github.com/lmco/tir/issues/95)) ([189f961](https://github.com/lmco/tir/commit/189f9613c56ccba1a1778fade81fdf2d22e75858)), closes [lmco/tir#82](https://github.com/lmco/tir/issues/82)
* **auth:** show a refused provider sign-in on the login page ([#197](https://github.com/lmco/tir/issues/197)) ([4c57a1e](https://github.com/lmco/tir/commit/4c57a1ea22f1e748f190cf636ea44d207226b255)), closes [lmco/tir#184](https://github.com/lmco/tir/issues/184)
* **boundary:** offer only RMF versions that have controls ([e5b2ce0](https://github.com/lmco/tir/commit/e5b2ce0bec8791e32e322eceb2dd1ab0fe336cfc)), closes [lmco/tir#80](https://github.com/lmco/tir/issues/80)
* Changing Team Members vue file name ([#8](https://github.com/lmco/tir/issues/8)) ([b82a1c1](https://github.com/lmco/tir/commit/b82a1c17c783e0eadea4213d0d40ad6f2971071f))
* **db:** enable WAL and busy timeout for sqlite ([#59](https://github.com/lmco/tir/issues/59)) ([0c7427e](https://github.com/lmco/tir/commit/0c7427e323e8335ec50ce8415babf025283f4d16))
* **db:** run startup migrations on the app's sequelize instance ([#4](https://github.com/lmco/tir/issues/4)) ([eebc238](https://github.com/lmco/tir/commit/eebc238d28150b2ef1fce1e4e636627144a096d5)), same change as [mitre/tir#264](https://github.com/mitre/tir/pull/264)
* **db:** stamp creationDate and lastUpdate in UTC ([#186](https://github.com/lmco/tir/issues/186)) ([b3665e8](https://github.com/lmco/tir/commit/b3665e8bc319f6310c4d1b5e5e08ee4d695066d4)), closes [lmco/tir#133](https://github.com/lmco/tir/issues/133)
* **exports:** return 422 when the control revision is missing ([#101](https://github.com/lmco/tir/issues/101)) ([de83e0e](https://github.com/lmco/tir/commit/de83e0e12fb5993e4a649fb6b453116bf371d461)), closes [lmco/tir#94](https://github.com/lmco/tir/issues/94)
* **exports:** use the model field names in the SCA export query ([#87](https://github.com/lmco/tir/issues/87)) ([5ae154c](https://github.com/lmco/tir/commit/5ae154c40b7399b48772b0c9b73adff0326c23f4)), closes [lmco/tir#78](https://github.com/lmco/tir/issues/78)
* **import:** import a Nessus host that has no findings ([#159](https://github.com/lmco/tir/issues/159)) ([f942f02](https://github.com/lmco/tir/commit/f942f02da19d3ed046c47bff578f47af1e5c9996)), closes [lmco/tir#68](https://github.com/lmco/tir/issues/68)
* **logging:** apply the saved log settings when TIR starts ([#86](https://github.com/lmco/tir/issues/86)) ([60d370d](https://github.com/lmco/tir/commit/60d370d0767faeaba17e6a14400dfe4bac60de1a)), closes [lmco/tir#85](https://github.com/lmco/tir/issues/85)
* **logging:** report a failed log output instead of an uncaught exception ([#134](https://github.com/lmco/tir/issues/134)) ([fdca1ec](https://github.com/lmco/tir/commit/fdca1eccbc21fac46ac30de7a0f154a1e6adaaab)), closes [lmco/tir#127](https://github.com/lmco/tir/issues/127)
* **members:** let a Co-owner manage members ([#88](https://github.com/lmco/tir/issues/88)) ([752f103](https://github.com/lmco/tir/commit/752f103de6a6ba7055e33d00f7df1da83c674954)), closes [lmco/tir#79](https://github.com/lmco/tir/issues/79)
* **migration:** STIG baseline migration errors and lossy-migration warnings ([#11](https://github.com/lmco/tir/issues/11)) ([5c2571d](https://github.com/lmco/tir/commit/5c2571d60cb858bd3ef94c9b638c67ec35964378))
* **override:** keep one STIG override per system, rule, and lock type ([#36](https://github.com/lmco/tir/issues/36)) ([b2a07d0](https://github.com/lmco/tir/commit/b2a07d002317775f7a9319822418de4ba32a233e)), closes [lmco/tir#34](https://github.com/lmco/tir/issues/34) [lmco/tir#51](https://github.com/lmco/tir/issues/51)
* **overrides:** unlock a STIG override on one system only ([#32](https://github.com/lmco/tir/issues/32)) ([fa37821](https://github.com/lmco/tir/commit/fa378211b10f87ded9d939ca6f8d89fc97b83dba)), closes [lmco/tir#28](https://github.com/lmco/tir/issues/28)
* **sctm:** key the control list on the record item id ([#98](https://github.com/lmco/tir/issues/98)) ([2f360ab](https://github.com/lmco/tir/commit/2f360ab89cb946dd1a350aba7c899b7d5ccff11a)), closes [lmco/tir#81](https://github.com/lmco/tir/issues/81)
* **sctm:** list the CCIs of base controls in the SCTM and SCA exports ([#18](https://github.com/lmco/tir/issues/18)) ([bf3579d](https://github.com/lmco/tir/commit/bf3579de155b930671b8aab619bd10e9fb5db9ae)), closes [mitre/tir#218](https://github.com/mitre/tir/issues/218) [mitre/tir#217](https://github.com/mitre/tir/issues/217)
* **sctm:** remove the unused Transition import ([#100](https://github.com/lmco/tir/issues/100)) ([29533a8](https://github.com/lmco/tir/commit/29533a8361aa06631c184007e380a6f06a21bdcc)), closes [lmco/tir#99](https://github.com/lmco/tir/issues/99)
* **users:** only an Admin can change a user's role ([#54](https://github.com/lmco/tir/issues/54)) ([63a67b0](https://github.com/lmco/tir/commit/63a67b0e8a6cf5152280de8b625c614f0399745d))

### Performance

* **db:** add indexes on foreign key columns ([mitre/tir#248](https://github.com/mitre/tir/pull/248)) ([00aa66b](https://github.com/lmco/tir/commit/00aa66b3a39467caeffc6c6e740f421dbaebb20b))
