# Sub-Store 入口归属与运营商改名脚本

根据节点名识别落地地区，并查询入口 IP 的归属。大陆入口命名为「城市+运营商+落地代码」，如 `杭州电信 HK`。非大陆入口只保留落地代码，如 `US`。家宽、倍率保留在末尾，重名节点自动编号。

节点地区无法识别、查询失败或 DoH 失败时保留原名。`keep_original=false` 也不会丢弃落地信息。

## 使用

在 Sub-Store 前端打开「脚本 / 操作脚本」，新建脚本，粘贴 `main.js` 内容后对订阅执行。

脚本默认使用 ip-api 批量查询，单批最多 100 个 IP。同一入口 IP 会去重。域名入口先经 HTTPS DoH 解析，再查询解析出的 IP。DoH 默认使用 AliDNS。

DoH 失败会按 `retries` 重试，之后保留原名并跳过该入口，不会把域名交给 ip-api。设 `dns=false` 可选择让 ip-api 解析域名，但会通过明文 HTTP 发送域名，且结果可能受 GeoDNS 影响。

## 名称处理

地区识别优先使用节点名中的地区关键词，随后识别国家代码和旗帜。脚本生成的名称可以重复运行。信息、流量和到期提示节点会跳过。

家宽标记统一为 `🏠`。倍率只保留数字，例如 `0.5倍` 显示为 `0.5`。家宽和倍率位于节点名末尾，重复编号放在标记之前。

## 常用参数

- 查询：`batch`、`batch_size`、`dns`、`doh`、`api`、`timeout`、`retries`、`concurrency`、`cache_ttl`
- 改名：`region`、`number`、`number_sep`
- `api`：自定义单条查询 URL 模板，支持 `{{server}}`、`{{proxy.server}}` 和 `{{lang}}`。设置后会关闭批量查询与 DoH。
- `cache_ttl`：查询缓存时长，默认 300 秒。
- `number_sep`：重名编号的分隔符，默认空格。

## 注意

ip-api 免费接口使用明文 HTTP，不允许商业用途。入口 IP 会发送给该服务。DoH 默认使用 HTTPS，但 DoH 服务商会收到待解析的域名。`dns=false` 会将域名以明文 HTTP 发送给 ip-api。

运行离线回归测试：`node test.mjs`。
