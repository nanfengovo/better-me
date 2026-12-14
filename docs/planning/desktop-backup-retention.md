# BetterMe 本机回滚版本

macOS 正式版使用 `pnpm desktop:smoke` 确认打包结果。本地图像资源版本使用 `pnpm desktop:smoke -- --local-agent-art`。更换项目旁的正式应用后，可运行 `pnpm desktop:smoke -- --installed` 验证已安装版本并整理备份。验证使用独立临时配置，不接管个人账号。

通过应用签名、渲染、招聘接口、运行时退出和端口关闭检查后，脚本在打包锁内登记构建签名 CDHash，并保留最近五个不同的已验证构建。新候选与已安装版不同且尚无备份时，先创建应用副本，复验签名后纳入列表。按各备份目录创建时间排序。重复执行同一构建不会增加版本数。同一版本号下的不同构建可以分别回滚。

- 当前安装位置 `../BetterMe.app`、QA 和 Dev 版本不参加清理。仅打包、验证未通过、CI 和镜像权限预检不触发轮换。
- 只处理 `output/.app-backups/<一级目录>/BetterMe.app`。成功记录位于该备份根目录的 `.successful-builds`。没有成功记录的历史包、签名不匹配的包、链接到外部的包、混有数据库的包和正在使用的旧包会保留。不要手动创建成功记录。
- 清理只移除旧应用包本身。数据库、工作区以及所在目录中的其他资料不参与。手动复制和临时脚本生成的无记录副本可能额外占用空间。
- 旧版源码关联应用的 `scripts/sync-local-desktop-dist.mjs` 另行保留五个通过内容校验的不同资源版本。它不处理当前 ASAR 正式应用。

回归测试可运行 `node --import tsx --test apps/desktop/tests/app-backups.test.cjs apps/desktop/tests/distribution-identity.test.cjs apps/desktop/tests/sync-dist.test.ts`。
