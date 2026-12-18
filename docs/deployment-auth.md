# 统一登录：使用与部署

本批实现与隔离验收证据见 [交付报告](reports/deployment-auth-2026-11-05.md)；以下为操作指南，不把测试就绪当成生产渠道已开通。

## 普通用户

直接使用 BetterMe 本机账号，或选择部署方已开通的社交登录。无需安装 Casdoor、申请 OAuth 应用或填写平台密钥。身份服务离线时仍可使用原本机账号；只有外部登录方式的账号需等身份服务恢复，不会被自动分配替代身份。

已有资料先用原账号登录，再在「登录方式与账号关联」中核对本机密码并显式关联统一身份。不按相同邮箱、手机号或昵称合并。更换网站域名、浏览器或电脑不会自动搬运本地草稿、模型配置或账号资料。

## 部署管理员：选择模式

| 模式 | 设置 | 行为 |
| --- | --- | --- |
| 保持现有安装 | 不设置，默认 `auto` | 兼容原私有 `oidc.json`，不存在时使用本机账号；不改 issuer、owner 或资料目录 |
| 仅本机账号 | `BETTERME_AUTH_MODE=local` | 不读取 OIDC 密钥、不连接身份服务；保留原绑定和账号，不删除任何记录 |
| 在线统一身份 | `BETTERME_AUTH_MODE=unified` | 由管理员提供现有身份中心与本部署客户端；配置错误或上游离线仍保留本机登录 |

Web 开发入口和正式 Node/Docker runtime 使用同一配置加载器。静态 Pages 不含认证后端；临时预览域名也不自动获得平台授权。真实授权使用固定开发域名或正式 HTTPS 域名，不使用通配回调、共享 AppID 或公共扫码中转。

正常启动时，缺少 OIDC 配置会保留本机密码入口，QQ、微信等渠道显示「待开通」。旧版本内置的模拟身份只用于隔离测试。若某个历史账号只有模拟身份，当前版本无法凭真实 QQ、微信或同名本机账号进入它的工作区。保留原浏览器配置、旧身份文件和工作区，按原身份核验归属后再单独处理恢复。切勿用新账号覆盖或按昵称合并。

### 接入已经存在的身份中心（推荐）

继续使用原 Casdoor issuer、账号库与签名密钥；为每个 BetterMe 部署登记自己的客户端和精确回调。当前渠道目录适配 Casdoor v4.25.0 的公开应用目录，不宣称可直接替换任意 OIDC 产品。

两种配置来源二选一：

1. **现有私有 JSON**：设置 `BETTERME_OIDC_CONFIG=/absolute/private/oidc.json`，结构沿用 `issuer`、`clientId`、`clientSecret`、`callbackUrl`、`allowLoopbackHttp`。保持 0600 和单文件，禁止链接到公开或源码目录。
2. **部署环境 + secret**：设置下表中的非秘密配置，把客户端密钥通过 `_FILE` 或部署平台的服务端 secret 注入。不得混用 JSON 与字段配置，也不得同时设置密钥文本和密钥文件。

| 服务端变量 | 用途 |
| --- | --- |
| `BETTER_ME_PUBLIC_ORIGIN` | 精确 BetterMe origin，例如 `https://betterme.example.com`；不带路径、查询或凭据 |
| `BETTERME_OIDC_ISSUER` | 管理员控制的固定身份 issuer，例如 `https://identity.example.com` |
| `BETTERME_OIDC_CLIENT_ID` | 该 BetterMe 部署的 OIDC client ID |
| `BETTERME_OIDC_CLIENT_SECRET_FILE` | 私有文件或 secret mount 的绝对路径，推荐；只由后端读取 |
| `BETTERME_OIDC_CLIENT_SECRET` | 不支持文件挂载的平台可用服务端 secret 注入；不要写入命令行、示例或前端环境 |
| `BETTERME_OIDC_ALLOW_LOOPBACK_HTTP` | 仅隔离本机开发设 `true`；不会允许外网 HTTP |

字段配置根据 public origin 派生唯一回调 `/api/v1/agent/identity/oidc/callback`；JSON 配置若同时指定 public origin，两者必须一致。Host/反向代理请求头不会决定 issuer 或回调。

`auto` 模式的旧默认路径保持原样。新 Linux/Windows/macOS 部署请显式设置 `BETTERME_OIDC_CONFIG`，或使用字段配置，不依赖个人 Mac 目录。原生正式运行另设置私有 `BETTER_ME_DATA_DIR`，构建后执行 `node --import tsx apps/web/server/runtime-server.ts`；账号目录仍沿用该入口原位置，不与开发账号目录自动合并。

### Docker 接入现有身份服务

管理员在仓库外准备 `deployment.env`，只包含模式、public origin、issuer、client ID、**宿主机密钥文件路径**。密钥本身放在受保护的独立文件，不能放进该 env、Dockerfile/build args、VITE 变量或 Git。

```sh
docker compose --env-file /absolute/private/deployment.env -f compose.yaml -f compose.oidc.yaml config --quiet
docker compose --env-file /absolute/private/deployment.env -f compose.yaml -f compose.oidc.yaml up -d --build --wait
docker compose --env-file /absolute/private/deployment.env -f compose.yaml -f compose.oidc.yaml exec web node --import tsx apps/agent-host/scripts/check-identity.ts
```

`compose.oidc.yaml` 仅给 Web 容器挂载该客户端 secret，不启动或复制 Casdoor。默认网页端口仍绑定宿主机 loopback；由受控反向代理提供 HTTPS。示例见 `deploy/reverse-proxy.conf.example`，需管理员替换域名和证书路径，不能直接安装占位配置。

**文件权限**：Linux 文件型 Compose secret 保留宿主机文件所有权，不能靠 YAML 的 `uid/mode` 字段自动修正。应由管理员/secret manager 将实际挂载文件安全提供给容器 UID 1000（0400/0600，父目录受保护），不要改成全局可写或复制进镜像。Windows 使用受限 ACL，并从实际容器运行脱敏检查。Docker Desktop 的文件共享和权限映射以实际检查为准。[Docker 官方说明](https://docs.docker.com/reference/compose-file/services/#secrets)

非秘密 public origin 必须与代理保留的 Host 一致；网关拒绝陌生 Host/Origin 和任意跨站 API 请求，仅精确 GET OIDC 回调进入既有一次性 state/浏览器 Cookie/PKCE/签名验证。不要暴露开发 token 或直接使用 Vite 作为公网认证后端。

使用会话鉴权的运行时网关会将登录凭据限定到 `/api` 和岗位连接入口 `/__better-me/dev/local-job-index`，岗位服务只接收网关注入的内部认证与账号标识。反向代理需分别保留每条 `Set-Cookie` 响应头。若升级前已经登录，工作台可用但岗位服务仍提示鉴权失败，可退出后重新登录一次，浏览器会换掉原本只适用于 Agent 的旧 Cookie。无需清除站点数据或重建账号。

### 脱敏就绪检查

```sh
pnpm auth:check --config /absolute/private/oidc.json
```

不提供参数时使用服务端环境和原默认配置路径；本机模式可设置 `BETTERME_AUTH_MODE=local` 后执行。检查不写账号或配置，输出模式、配置来源、固定状态码和各渠道枚举，不输出密钥、client ID、provider 内部名字或个人资料。

常见结果：`local_only`、`oidc_configuration_missing`、`oidc_configuration_conflict`、`oidc_configuration_invalid`、`oidc_discovery_unavailable`、`oidc_discovery_invalid`、`oidc_catalog_unavailable`、`oidc_login_disabled`、`unified_ready`。非 ready 返回非零；应用基础健康与在线登录就绪分开，身份服务故障不会让本机账号跟着重启。

`unified_ready` 只代表发现/目录和至少一种统一登录方式可用，不是所有渠道已开通，也不是完整供应商登录验收。

## 运营方：可选新建身份中心

只有没有既有身份中心、且明确新建部署时执行。普通用户不执行本节。已有用户库不要运行初始化、换 issuer 或切空卷来修登录。

1. 准备管理员控制的两个固定 HTTPS origin、TLS/反向代理和一个**仓库外尚不存在的目录**，父目录须已存在。
2. 生成新安装配置：

   ```sh
   pnpm auth:identity:init --directory /absolute/NEW-private-identity --issuer https://identity.example.com --app-origin https://betterme.example.com
   ```

   命令仅创建该新目录（0700）和私有文件（0600）；拒绝已有目录、仓库内目录和 HTTP 公网地址。不下载程序、不启动服务、不打开原数据。生成随机管理员密码和不同客户端密钥，具体值只保存在私有文件，不打印；签名证书由 Casdoor 首次插入时独立生成，不使用共享私钥。若写入中断，保留该新目录供管理员检查，不自动覆盖重试。

   仅在新部署需要预置 QQ 或微信 PC 网站应用时，才在上述命令末尾追加 `--social-config /absolute/private/social.json`。可只写一家，或同时写两家。使用仓库外受保护的目录和普通文件，Unix 下分别设置为 0700 和 0600，由执行命令的用户持有。文件不能是符号链接或硬链接。以下占位符必须由管理员在本机私有文件中替换。

   ```json
   {
     "qq": { "clientId": "<QQ App ID>", "clientSecret": "<QQ App Key>", "canSignIn": false, "canSignUp": false },
     "wechat": { "clientId": "<微信 AppID>", "clientSecret": "<微信 AppSecret>", "canSignIn": false, "canSignUp": false }
   }
   ```

   登录与注册默认分别关闭。仅开启 `canSignIn` 时只允许已有身份登录，要开放新用户注册需同时开启 `canSignUp`。不允许只开注册。初始化仅写入业务应用，管理员应用不挂载社交渠道。平台凭据进入私有 `init_data.json`，不要将这个文件交给 Web、桌面端或模型。身份中心使用 HTTPS 域名，包含 QQ 时不带端口。命令仅校验格式与本地权限，域名归属、解析、平台审批和授权仍需另行验收。

   已有安装继续使用原身份中心、客户端和账号目录。在原 `app-betterme` 中按[渠道配置](casdoor.md)添加应用，禁止对原安装重新运行初始化命令。

3. 管理员按上文处理 UID/ACL，使 Casdoor UID 1000 只读访问 `conf/app.conf` 与 `init_data.json`，并妥善保管 `bootstrap.private.json`。不要把整个个人配置目录挂载进容器。
4. 独立部署身份中心：

   ```sh
   docker compose --env-file /absolute/NEW-private-identity/deployment.env -p betterme-identity -f deploy/identity/compose.yaml config --quiet
   docker compose --env-file /absolute/NEW-private-identity/deployment.env -p betterme-identity -f deploy/identity/compose.yaml up -d --wait
   ```

   固定 Casdoor v4.25.0；仅发布 loopback 18000，SQLite/WAL 与日志在独立命名卷 `/logs`，初始化 `NewOnly` 不覆盖已有对象。保持该 project/卷不变，不执行 `down -v`。正式供应链部署应再固定经验证的镜像摘要，升级须备份与回归。
5. 在发布域名之前核对管理员密码、专用证书及恢复策略；用自己拥有的应用配置各平台 provider，最小 scope、空 `Binding rule`，逐家完成回调、审核和真实授权。不传私有配置时，新实例没有预装社交渠道。
6. 按上节把 BetterMe 接到这个身份中心，运行脱敏检查，再使用专用测试账号验首次登录、原账号显式关联、重复登录、取消、重放、离线和跨账号拒绝。两个后端都要能通过所配置的 HTTPS issuer 访问同一身份服务；不要把 issuer 改成 Docker 内部别名来解决网络问题。

身份平台不能免除供应商开通。平台回调是 `https://identity.example.com/callback`；BetterMe 回调是 `https://betterme.example.com/api/v1/agent/identity/oidc/callback`，两层不能混填。配置要求和真实开通状态分别见 [Casdoor 操作](casdoor.md)、[平台研究](research/social-login-platforms-2026-11-04.md)。部署借鉴 [Casdoor 固定版本配置](https://github.com/casdoor/casdoor/blob/v4.25.0/conf/app.conf)、[证书初始化](https://github.com/casdoor/casdoor/blob/v4.25.0/object/cert.go) 和 [官方容器部署](https://casdoor.ai/docs/deployment/docker/)，没有重新实现 OAuth。

## 正式托管：固定域名、进程和数据卷

临时隧道可用于演示，但不会在 Dot 会话撤收后保持入口，也不能代替常驻服务管理器。正式部署需要支持后台常驻和持久存储的宿主，使用固定 HTTPS 域名和受控反向代理。仅暴露代理的 443，BetterMe 上游保持绑定到宿主回环地址。站点启用统一身份时，在下列命令的 `config` 或 `up` 前追加 `-f compose.oidc.yaml`。

1. 先确认并备份当前 BetterMe 容器实际挂载到 `/data` 的卷。升级时复用该卷；不要新建空卷替代它。全新部署才显式创建专用卷，且与其他环境隔离。停写或使用 SQLite 安全备份机制后再备份，不直接复制活跃的数据库文件。
2. 在私有部署参数中指定 `BETTER_ME_PUBLIC_ORIGIN`（准确的 HTTPS 域名，不含路径）和 `BETTER_ME_DATA_VOLUME`（真实的持久卷名称）。`compose.hosted.yaml` 要求外部卷已存在，不会因换 Compose 项目名偷偷新建空库，也不会随 Compose 项目删除。
3. 用同一个持久服务入口完成配置检查和更换；不得在新域名上将旧浏览器草稿当成已迁移。每个环境只启动一个写入该卷的运行时。托管工作台使用配置的公网域名；回环端口供代理和内部健康检查，不作为第二个浏览器入口。

   ```bash
   docker compose --env-file /absolute/private/deployment.env -f compose.yaml -f compose.hosted.yaml config --quiet
   docker compose --env-file /absolute/private/deployment.env -f compose.yaml -f compose.hosted.yaml up -d --build --wait
   ```

4. 从用户使用的浏览器验收：首页从外链可开，未登录的私有接口仍返回鉴权错误；即使入口将回源 Host 写成回环地址，浏览器收到的服务地址也应为已配置的公网 HTTPS 地址，而不是 localhost；专用测试账号重启前后不必重建，同一任务历史和岗位数据仍可读；Agent 进行中关闭页面再打开可重新连上实时流。再检查冷开、热开和切页时延。内部 `/healthz` 通了不等于公网可用。
5. 验收失败先回退到同一卷、同一域名下已验证且数据兼容的旧镜像；若数据结构已变化，先做离线恢复验证。不能用删数据、清浏览器存储、关闭权限校验或换空卷来掩盖问题。

无 Docker 时可以由主机服务管理器托管 `node apps/web/server/runtime-supervisor.mjs`，配置私有的持久 `BETTER_ME_DATA_DIR`，并让 TLS 代理独立常驻。此监督器只恢复应用进程，不能恢复已被回收的云电脑、域名或隧道。

### 可选：启用企业公开岗位采集

桌面开发版的商业招聘平台采集依赖本机专用浏览器；托管版不挂载这条浏览器通道，不读取本机账户、浏览器资料或验证码。托管版可以预览和刷新由部署者审核、启用的企业公开岗位源，两者的能力和状态分别显示。

- 在正式部署的私有配置里设 `BETTER_ME_HOSTED_SOURCE_IDS` 为审核目录 `config/sources/catalog.json` 中受支持的 Greenhouse / Ashby 公开企业来源 ID，多个 ID 用逗号分隔。示例：`BETTER_ME_HOSTED_SOURCE_IDS=reviewed-hudl-official`。留空不会自动启用来源，也不会自动执行采集。示例只是一个公开企业来源，不代表覆盖全网或特定城市。
- 启动后通过「岗位地图 → 采集新岗位 → 已启用的企业公开来源」核对来源、关键词与地域，确认后再刷新。先验证预览有记录，再检查实际刷新回执和列表命中；来源读取成功但筛选条件没有匹配时，应显示真实零命中而非采集失败。
- 公网普通用户不能改共享来源配置；未启用来源时，可以手工粘贴已获准的岗位原文，或请部署端添加受支持来源。不要为齐平台而挂载浏览器配置、登录态、验证码处理或请求代理，也不要将公开工作区变成任意 URL 拉取服务。

### 可选：岗位工作室最终导出

普通浏览器打印、DOCX 下载不需要启用服务端渲染器。最终导出默认关闭；当前基础镜像不自带经过验收的 Chromium 或 LibreOffice。只有在部署环境内准备好固定版本、只读的可信执行器和有效的系统隔离后，管理员才可通过专用 Compose 覆盖文件向 `web` 服务注入以下配置：

- `BETTERME_HOSTED_CAREER_EXPORT=1`，并按实际支持的格式明确配置执行器绝对路径及其 SHA-256。
- PDF：`BETTERME_CAREER_EXPORT_CHROMIUM`、`BETTERME_CAREER_EXPORT_CHROMIUM_SHA256`。
- DOCX：`BETTERME_CAREER_EXPORT_SOFFICE`、`BETTERME_CAREER_EXPORT_SOFFICE_SHA256`。可选的 `BETTERME_CAREER_EXPORT_SOFFICE_READ_PATHS` 仅列只读的程序依赖绝对路径，不要授权用户资料目录。

不要挂载工作站浏览器、系统账号目录或凭据，也不要为让渲染器启动而放宽宿主隔离。以合成文件核验每种格式能在目标容器里完成、无外联且不会读取宿主文件，才算该格式对公网用户可用。未配置或校验失败时仍可使用普通下载。

## 数据与上线范围

更改部署配置不迁移 owner、密码摘要、原绑定或资料；本轮没有数据库 schema 迁移。新身份服务会产生新的 `issuer + sub`，不能假定“换 URL”仍是同一个身份。现有外部-only账号先维护原身份服务；需要迁移时另做有备份、逐账号证明和回执的专项流程。不能按邮箱自动合并，也不能为了测试占用真实外部主体。

浏览器 origin 改变会改变本地草稿存储空间。服务端账号/Agent 数据、浏览器草稿/版本、身份库/证书分别备份；配置回退不需要删库或覆盖旧文件。在线身份服务会处理身份资料，但不会因此自动上传简历、迁移模型密钥或继承原生工具权限。

本交付包含跨环境配置、HTTPS 同源网关、可选管理员部署和隔离验收，不替代公网防滥用、灾备、账号找回、容量/多实例及真实供应商资质验收。没有现成域名、TLS、目标服务器与生产凭据时，代码就绪不能称线上统一登录已开通。
