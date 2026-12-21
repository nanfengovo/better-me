# BetterMe 本机回滚版本

macOS 正式版使用 `pnpm desktop:smoke` 确认打包结果。本地图像资源版本使用 `pnpm desktop:smoke -- --local-agent-art`。更换项目旁的正式应用后，可运行 `pnpm desktop:smoke -- --installed` 验证已安装版本并整理备份。验证使用独立临时配置，不接管个人账号。

通过应用签名、渲染、招聘接口、运行时退出和端口关闭检查后，脚本在打包锁内登记构建签名 CDHash，并保留最近五个不同的已验证构建。新候选与已安装版不同且尚无备份时，先创建应用副本，复验签名后纳入列表。按各备份目录创建时间排序。重复执行同一构建不会增加版本数。同一版本号下的不同构建可以分别回滚。

- 当前安装位置 `../BetterMe.app`、QA 和 Dev 版本不参加清理。仅打包、验证未通过、CI 和镜像权限预检不触发轮换。
- 只处理 `output/.app-backups/<一级目录>/BetterMe.app`。成功记录位于该备份根目录的 `.successful-builds`。没有成功记录的历史包、签名不匹配的包、链接到外部的包、混有数据库的包和正在使用的旧包会保留。不要手动创建成功记录。
- 清理只移除旧应用包本身。数据库、工作区以及所在目录中的其他资料不参与。手动复制和临时脚本生成的无记录副本可能额外占用空间。
- 旧版源码关联应用的 `scripts/sync-local-desktop-dist.mjs` 另行保留五个通过内容校验的不同资源版本。它不处理当前 ASAR 正式应用。

回归测试可运行 `node --import tsx --test apps/desktop/tests/app-backups.test.cjs apps/desktop/tests/distribution-identity.test.cjs apps/desktop/tests/sync-dist.test.ts`。

## 本机开发产物清理

Turbo 在每次运行开始时按 `turbo.json` 回收超过 7 天的缓存，容量超过 2 GB 时优先淘汰旧条目。构建完成时可以暂时超过阈值。关联工作树共享缓存，运行时以当前工作树的配置为准。

macOS 的安装回滚和打包残留按工作树选择启用。配置文件是本机忽略的 `output/.desktop-distribution/retention.local`，两行依次为 `betterme-v1` 和仓库根目录的物理绝对路径，末尾保留换行。仅允许当前用户拥有的常规文件，其他用户不能拥有写权限。移走配置即可停用这两项。移动仓库后旧配置自动失效。

- 本机正式打包或正式桌面冒烟成功后，在分发锁内检查相邻的 `../.betterme-app-backups`。按备份目录创建时间保留最近三份安装回滚包。已安装应用、前三份和待清理包均须通过内容及 macOS 签名检查。跳过未满一小时、正在使用、含受保护数据或验证失败的旧包。同目录的其他文件保留。项目内五版成功构建策略独立运行。
- 打包通常在退出时清除本次临时目录。异常退出的 `betterme-distribution-*` 必须来自本工作树、带有打包前的文件清单摘要且超过七天。检查进程已退出、无文件占用、清单未变化后才清理。QA、Dev 打包只触发临时目录维护。CI 跳过本机维护。历史无标记目录、冒烟配置、通用临时目录和源码副本不参与。
- 删除前先将候选项移入同级私有目录复核。复核失败时尝试恢复。若原路径已被占用或进程在此时被强制终止，检查 `.betterme-retiring-*` 隐藏目录，后续自动维护不会删除它。

在仓库根目录执行下列命令可只预览候选项。

```sh
node --input-type=module -e 'import { maintainLocal } from "./apps/desktop/scripts/local-retention.mjs"; console.log(await maintainLocal(process.cwd()))'
```

隔离测试用 `node --test apps/desktop/tests/local-retention.test.cjs`。
