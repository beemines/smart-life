<div align="center">

# Smart Life

**本地生活服务平台 · Java 后端 + Vue 前端**

商户发现 / 优惠券抢购 / 探店分享 / 关注动态

[![Build](https://github.com/beemines/smart-life/actions/workflows/ci.yml/badge.svg)](https://github.com/beemines/smart-life/actions/workflows/ci.yml)
![Java](https://img.shields.io/badge/Java-21-ED8B00?style=flat-square)
![Spring Boot](https://img.shields.io/badge/Spring%20Boot-3.5.16-6DB33F?style=flat-square)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)

[功能概览](#功能概览) · [实现要点](#实现要点) · [快速开始](#快速开始) · [接口示例](#接口示例) · [开发与测试](#开发与测试)

</div>

## 项目介绍

SmartLife 面向本地生活消费场景，提供商户与分类查询、优惠券抢购、探店笔记、关注动态和用户签到等后端接口。项目重点放在缓存访问路径、Redis 数据结构和异步订单处理上。

当前仓库包含 **Spring Boot 后端、Vue 3 前端、Nginx 配置、MySQL 初始化脚本和测试代码**。前端直接通过 HTML 引入 Vue、Element Plus 与 Axios，无需 npm 打包。

## 功能概览

| 模块 | 当前功能 |
| --- | --- |
| 用户与会话 | 模拟短信验证码登录、Redis Token 存储、请求续期、当前用户信息、退出当前会话 |
| 商户与分类 | 商户详情、分类列表、按分类分页、名称搜索、商户信息更新 |
| 优惠券 | 普通券与秒杀券创建、商户券列表、库存校验、一人一单、异步创建订单 |
| 到店买单 | 商户确认消费账单、门店促销与最多三张已购券抵扣、平台权益择优、模拟补付核销、部分退款与全额撤销 |
| 探店笔记 | 发布笔记、热门笔记、个人笔记、点赞与取消点赞、最近点赞用户 |
| 关注动态 | 关注与取消关注、共同关注、基于收件箱的滚动动态查询 |
| 用户签到 | Redis Bitmap 签到、连续签到天数统计 |
| 图片上传 | PNG/JPEG 内容校验、归属记录、本地存储、本人文件幂等删除 |

## 实现要点

### 1. 商户详情的多级缓存

商户详情使用 Caffeine、Redis、共享布隆过滤器与 MySQL。更新持锁到 SQL 提交后再失效缓存；冷读在同一把锁内完成回源与两层填充，避免旧值晚填。持久同步记录未完成时优先读 MySQL，不让旧空值挡住新商户。既有 RocketMQ 以广播模式通知各实例清理本地缓存，失败由定时任务重试。

- 商户详情本地缓存：最多 10,000 项，写入后 3 分钟过期。
- 商户 ID 布隆过滤器：启动时初始化，新增商户提交后追加，失败可恢复。
- 商户分类列表：独立使用 Caffeine + Redis 缓存。

入口：[ShopServiceImpl](src/main/java/com/bee/smartlife/service/impl/ShopServiceImpl.java)、[CacheClient](src/main/java/com/bee/smartlife/utils/CacheClient.java)。

权限、同步状态、首次库存发布与旧库迁移见 [P1 运行说明](docs/p1-boundaries.md)。此处是功能一致性验证，尚无支撑性能数字的压测报告。

### 2. Redis Lua + RocketMQ 异步抢购

```text
抢购请求
  └─ Redis Lua：检查库存 → 检查重复领取 → 预扣库存
       └─ RocketMQ：发送订单消息 → 消费者创建订单
            └─ Redisson 用户锁 → 重复订单检查 → MySQL 条件扣库存 → 保存订单
```

Lua 将服务端提供的活动状态、Redis 服务端时间、库存、重复领取和预扣放在同次执行中。活动领取区间为 `[begin,end)`，默认业务时区 `Asia/Shanghai`。券、数据库库存与首次发布意图先在 MySQL 提交，再发布 Redis；重试不覆盖已存在的库存。订单持久化由 RocketMQ 消费者处理，数据库以 `stock > 0` 条件扣减；临时失败请求消息重试。

**抢购接口返回字符串订单 ID 代表请求已持久受理，不代表订单已完成落库或支付。** 客户端通过请求标识或订单 ID 查询真实结果，现有抢购页面显示处理中、已创建、已拒绝或待核对。

订单 ID 使用 UTC 秒差与 Redis 日序列，订单表以用户／优惠券组合唯一约束兜底。已有数据库需要执行一次增量迁移；序列保留、恢复约束及迁移步骤见 [订单安全说明](docs/order-safety.md)。

入口：[VoucherOrderServiceImpl](src/main/java/com/bee/smartlife/service/impl/VoucherOrderServiceImpl.java)、[seckill.lua](src/main/resources/seckill.lua)、[mq](src/main/java/com/bee/smartlife/mq)。

### 3. 到店优惠结算

复用商户详情与个人订单面板，区分购券款、消费抵扣和本次补付。服务端按门店促销、顾客明确选择的已购代金券、单店平台权益顺序试算；报价绑定金额与规则版本，支付时在 MySQL 事务里重新校验并核销。部分退款只处理本次模拟补付款，不恢复券；全额撤销补退余额并恢复原权益，不退购券款、券面值或库存。

当前为模拟支付，不包含真实收单、购物车或商品级退款分摊。运行与接口见[到店买单](docs/checkout.md)，实测见[多券与部分退款验收](docs/validation/checkout-followup.md)。

### 4. 会话、互动与动态

- **Redis Hash**：保存登录用户信息，拦截器读取 Token 并续期，请求结束清理 ThreadLocal。
- **Sorted Set**：保存点赞时间和关注动态，支持最近点赞用户与滚动分页。
- **Set**：保存关注关系，用交集查询共同关注。
- **Bitmap**：按月保存签到记录，统计连续签到天数。

## 技术栈

| 技术 | 版本 / 用途 |
| --- | --- |
| Vue / Element Plus / Axios | 3.5.45 / 2.14.8 / 1.21.0，页面与接口请求 |
| Nginx | 1.30.x，静态资源托管与 API 反向代理 |
| Java | 21 |
| Spring Boot | 3.5.16，Web 与配置管理 |
| MyBatis-Plus | 3.5.18.1，Boot 3 数据访问与分页 |
| MySQL | 8.4，业务数据持久化 |
| Redis | 8.4，会话、缓存、库存、点赞、关注动态、签到 |
| Caffeine | Spring Boot BOM 管理，本地缓存 |
| Redisson | 4.8.0，分布式锁与布隆过滤器 |
| RocketMQ Client | 5.5.1，使用经典 Producer / PushConsumer API |
| Hutool / Lombok | 5.8.48 / Boot BOM 管理，工具与实体简化 |
| Maven / JUnit 5 | 构建与测试 |
| Apache POI | 6.0.0，XLSX 名单事件流读取 |

依赖版本以 [pom.xml](pom.xml) 为准。

## 目录结构

```text
smart-life
├── .github/workflows/ci.yml    # 后端构建与前端检查
├── frontend/                  # HTML、CSS、JavaScript 与静态图片
├── deploy/nginx/nginx.conf    # 静态页面与 API 反向代理
├── scripts/                   # 静态资源与脚本语法检查
├── docs/                      # 配置说明与后续改进
├── src/main/java/com/bee/smartlife
│   ├── config/                # Redis、MQ、MVC 与 MyBatis 配置
│   ├── controller/            # HTTP 接口
│   ├── dto/                   # 请求与响应对象
│   ├── entity/                # 数据库实体
│   ├── mapper/                # 数据访问
│   ├── mq/                    # 订单消息生产与消费
│   ├── service/               # 业务逻辑
│   └── utils/                 # 缓存、会话与锁工具
├── src/main/resources
│   ├── db/smart-life.sql        # 仅表结构，无用户数据
│   ├── db/smart-life-demo.sql   # 可选的虚构商户演示数据
│   ├── mapper/                # SQL 映射
│   ├── application.yaml        # 环境变量配置
│   └── *.lua                  # 库存与锁脚本
└── src/test/java/             # 单元测试与手动集成实验
```

## 快速开始

### 1. 准备环境

- JDK 21、Maven 3.6.3+。
- MySQL 8.0、Redis、RocketMQ NameServer 与 Broker。
- 默认端口：应用 `8081`、MySQL `3306`、Redis `6379`、NameServer `9876`。

RocketMQ 的 NameServer 和 Broker 需要同时可用；可参考 [RocketMQ 官方部署文档](https://rocketmq.apache.org/docs/quickStart/01quickstart/)。

```bash
git clone https://github.com/beemines/smart-life.git
cd smart-life
```

也可用仓库自带的 Docker Compose 启动隔离演示环境并自动导入测试数据，见 [本地开发](docs/local-development.md)。

### 2. 初始化数据库

在 MySQL 客户端执行：

```sql
SOURCE /absolute/path/to/smart-life/src/main/resources/db/smart-life.sql;
-- 可选：导入少量虚构商户数据，便于调用查询接口。
SOURCE /absolute/path/to/smart-life/src/main/resources/db/smart-life-demo.sql;
```

结构脚本用于新建环境，重复执行会提示表已存在；不要在已有业务库上直接重建表。旧库按各批迁移顺序升级；本批新增权限、上传归属、商户缓存同步与券发布记录，见 [P1 迁移说明](docs/p1-boundaries.md)。

### 3. 设置连接信息并启动

PowerShell：

```powershell
$env:SMARTLIFE_DB_PASSWORD = "你的本机数据库密码"
# Redis 有密码时设置；无密码时无需配置。
# $env:SMARTLIFE_REDIS_PASSWORD = "你的 Redis 密码"
mvn spring-boot:run
```

Linux / macOS：

```bash
export SMARTLIFE_DB_PASSWORD='你的本机数据库密码'
mvn spring-boot:run
```

默认只监听 `127.0.0.1:8081`。连接端口、Redis 数据库、MQ 地址、上传目录等选项见 [配置说明](docs/configuration.md)。应用不会自动加载 `.env` 文件，请在终端或 IDEA 的运行配置中设置环境变量。

也可先打包，再启动：

```bash
mvn clean verify
java -jar target/smart-life-0.0.1-SNAPSHOT.jar
```

### 4. 启动前端

前端位于 `frontend/`，无需执行 `npm install` 或 `npm run build`。启动 Nginx 后访问 **http://127.0.0.1:8080/**；接口由 `/api/` 转发到后端 `127.0.0.1:8081`。

仓库提供可复用配置，具体命令见 [前端与 Nginx 启动说明](docs/frontend.md)。

### 5. 验证查询接口

```bash
curl http://127.0.0.1:8081/shop-type/list
curl http://127.0.0.1:8081/shop/1
curl "http://127.0.0.1:8081/shop/of/type?typeId=1&current=1"
```

导入演示数据后，`/shop/1` 应返回虚构商户 **SmartLife Cafe**。如果没有导入演示数据，需要自行创建商户；分类列表为空时接口会返回业务失败结果。

## 接口示例

| 方法 | 路径 | 功能 |
| --- | --- | --- |
| POST | `/user/code?phone=...` | 生成模拟验证码，开发日志中查看 |
| POST | `/user/login` | 手机号与验证码登录 |
| GET | `/user/me` | 当前登录用户 |
| POST | `/user/logout` | 撤销当前 Token，重复调用安全 |
| GET | `/shop-type/list` | 商户分类 |
| GET | `/shop/{id}` | 商户详情 |
| GET | `/shop/of/type?typeId=1&current=1` | 分类分页 |
| GET | `/voucher/list/{shopId}` | 商户优惠券 |
| POST | `/voucher/seckill` | 本店店主／管理员创建秒杀券，提交后发布库存 |
| PATCH | `/voucher/{id}/status` | 本店店主／管理员修改上下架状态 |
| POST | `/upload/blog` | 登录用户上传经过内容校验的 PNG/JPEG |
| DELETE | `/upload/blog?name=...` | 按上传返回的原始名称删除本人文件 |
| POST | `/voucher-order/seckill/{id}` | 抢购优惠券，异步创建订单 |
| GET | `/voucher-order/result/{orderId}` | 查询自己的订单受理结果 |
| GET | `/voucher-order/request/{requestKey}` | 按当前用户的幂等请求标识查询结果 |
| GET | `/blog/hot?current=1` | 热门探店笔记 |
| PUT | `/blog/like/{id}` | 点赞 / 取消点赞 |
| GET | `/blog/of/follow?lastId=...&offset=0` | 关注动态滚动查询 |
| POST | `/user/sign` | 签到 |

登录返回的 Token 直接放入 `authorization` 请求头，当前实现无需添加 `Bearer ` 前缀。业务响应使用统一结构：

```json
{"success": true, "data": {"id": 1}}
```

失败时返回 `success: false` 与 `errorMsg`。受保护接口在未登录时返回 HTTP 401。

## 开发与测试

前端资源、JavaScript 语法与 Vue 3 模板编译检查：`npm ci --ignore-scripts && npm run check:frontend`（需要 Node.js 22+，仅用于检查，运行页面无需 Node.js）。

```bash
# 无需连接外部服务：编译、单元测试、打包。
mvn clean verify

# 自动集成回归：先配置隔离服务及 SMARTLIFE_INTEGRATION_TESTS=true。
mvn -Dtest=StackUpgradeIT,OrderSafetyIT,RedisIdWorkerIT,OrderConsumptionIT test

# 手动集成实验：需要独立的 MySQL、Redis 与 RocketMQ 测试环境。
mvn -Dtest=SmartLifeApplicationIT,RedissonLockIT test
```

CI 在 JDK 21 上执行 `mvn clean verify`，另检查前端实际处理函数、资源、Vue 模板、Nginx 配置和静态页面访问。独立集成任务通过 Docker 启动 MySQL 8.4、Redis 8.4、RocketMQ 5.5.0，保留原有五组回归，并新增 `P1BoundaryIT`、`ShopCacheIT`、`P1VoucherIT`，覆盖权限、文件归属、真实两实例广播、活动边界与首次发布崩溃恢复。运行命令见 [本地开发与集成验证](docs/local-development.md)，本轮证据见 [P1 验证](docs/validation/p1-boundaries.md)。其余历史 `*IT` 仍是手动实验，其中包含批量写 Redis 的操作。

旧开发库先执行 [失败记录迁移](src/main/resources/db/migrations/2026-11-09-order-consumption-failure.sql)，再执行 [受理与恢复迁移](src/main/resources/db/migrations/2026-11-11-order-request-recovery.sql)。消费安全改动需要停止旧版生产者／消费者后协调切换，不支持新旧消费者混跑；说明及核对步骤见 [订单消费与补偿](docs/order-consumption.md) 和 [受理恢复操作说明](docs/order-recovery.md)。

## 当前边界与后续方向

当前版本适合本地学习、功能演示与后端工程实践。短信发送及支付／全额退款为模拟实现。现有个人页提供本人订单列表、详情、模拟支付、取消、超时关闭与商户核销；显式 ADMIN／OWNER 授权由部署者核实配置，普通用户不能自授角色。取消／退款返还库存但不释放一人一券资格。规则、接口及旧库迁移见 [订单生命周期](docs/order-lifecycle.md)，实际页面截图和测试见 [验证记录](docs/validation/order-lifecycle.md)。

已实现订单 ID 重投识别、锁竞争重试、持锁至事务完成、确定业务拒绝记录及订单归属校验的 Redis 补偿，并增加持久受理、原 ID 重发、结果查询与有审计的超时恢复。历史预占归属无法验证或库存损坏时保留人工核对记录，不根据库存差额盲目补量。服务级缓存工作负载数据见 [测量记录](docs/validation/cache-workload.md)；HTTP 容量压测仍待完成，详见 [Roadmap](docs/roadmap.md)。

逐项改造前后、验收场景及完成状态见 [todolist.md](todolist.md)。

商户可在原个人页按名单批量生成待支付券订单，支持 XLSX 导入、逐行结果和可恢复失败重试。持久批次复用已有订单受理与 MQ 消费链路，真实落单后才计成功；一人一券规则保留，付款后使用。列表新增经实际查询计划验证的复合索引，未引入无证据的模板缓存或商品购物车结算。旧库两份迁移、操作流程见 [批量发券](docs/voucher-distribution.md)；完整 179 项 Java／40 项前端测试、真实页面截图和测量边界见 [验证记录](docs/validation/voucher-distribution.md)。CI 另将 `VoucherBatchIT,OrderListPlanIT` 纳入集成测试。

## 参与贡献

券列表进一步将本页可核销商户授权合并为单次读取：20 张有效已支付券的权限查询从 20 次降至 1 次，授权只在当前请求复用，实际核销仍检查最新权限。本轮完整 180 项 Java、40 项前端与真实页面验证见[列表权限优化](docs/validation/order-list-permissions.md)。

欢迎提交 Issue 讨论问题与改进建议。较大改动请先说明具体场景；实现时优先复用现有页面、接口与服务逻辑，保持改动范围清晰，并提供相应验证结果。

## 许可证

[MIT License](LICENSE)。随前端分发的第三方库见 [第三方声明](frontend/THIRD_PARTY_NOTICES.md)。
