/**
 * Sub-Store 操作脚本：入口归属与运营商识别 (substore-isp-flag)
 *
 * 规范：
 * - 中国大陆入口：改为「城市+运营商 + 落地地区代码」，如「杭州电信 HK」
 * - 非大陆入口（含港澳台及海外）：仅显示「落地地区代码」，如「HK」、「US」
 * - 家宽标识统一保留为「🏠」，倍率完整保留原样数字（如「0.5」、「1.50」）
 * - 家宽和倍率始终位于节点名称末尾，如「杭州电信 HK 🏠 0.5」
 * - 重名节点在标识前自动编号：如「杭州电信 HK 1 🏠 0.5」、「杭州电信 HK 2 🏠 0.5」
 * - 批量端点 (ip-api /batch) + 国内 DoH 自解析 (AliDNS) + 滑动窗口限流 + 429 退避
 */

// ==========================================
// 1. 地区与国家代码映射
// ==========================================
const REGION_MAP = [
  { cc: 'HK', re: /香港|\bhong[\s-]*kong\b|\bhkg\b/i, bare: true },
  { cc: 'MO', re: /澳门|澳門|\bmacao\b|\bmacau\b/i, bare: true },
  { cc: 'TW', re: /台湾|台灣|\btaiwan\b|\btaipei\b|台北|新北|台中|台南|高雄|彰化|中华电信|中華電信|\bhinet\b|\bchunghwa\b/i, bare: true },
  { cc: 'CN', re: /中国(?!香港|澳门|台湾|臺灣)|大陆|內地|内地/i, bare: true },
  { cc: 'JP', re: /日本|东京|東京|大阪|埼玉|名古屋|\btokyo\b|\bosaka\b|\bjapan\b/i, bare: true },
  // 注意：KP 必须排在 KR 之前，否则「North Korea」会被 KR 的 \bkorea\b 抢走
  { cc: 'KP', re: /朝鲜|北韩|北朝鮮|\bnorth[\s-]*korea\b|\bdprk\b/i },
  { cc: 'KR', re: /韩国|韓國|南韩|首尔|首爾|\bsouth[\s-]*korea\b|\bkorea\b|\bseoul\b|한국/i, bare: true },
  { cc: 'MN', re: /蒙古|\bmongolia\b/i },

  { cc: 'SG', re: /新加坡|狮城|獅城|\bsingapore\b/i, bare: true },
  { cc: 'MY', re: /马来西亚|馬來西亞|大马|吉隆坡|\bmalaysia\b|\bkuala[\s-]*lumpur\b/i },
  { cc: 'TH', re: /泰国|泰國|曼谷|\bthailand\b|\bbangkok\b/i },
  { cc: 'ID', re: /印度尼西亚|印尼|雅加达|\bindonesia\b|\bjakarta\b/i },
  { cc: 'PH', re: /菲律宾|菲律賓|马尼拉|\bphilippines\b|\bmanila\b/i },
  { cc: 'VN', re: /越南|\bvietnam\b|\bviet[\s-]*nam\b/i },
  { cc: 'MM', re: /缅甸|\bmyanmar\b|\bburma\b/i },
  { cc: 'KH', re: /柬埔寨|\bcambodia\b/i },
  { cc: 'LA', re: /老挝|寮国|\blaos\b/i },
  { cc: 'BN', re: /文莱|\bbrunei\b/i },

  { cc: 'IN', re: /印度(?!尼西亚)|孟买|\bindia\b|\bmumbai\b|\bchennai\b/i },
  { cc: 'PK', re: /巴基斯坦|\bpakistan\b/i },
  { cc: 'BD', re: /孟加拉|\bbangladesh\b/i },
  { cc: 'LK', re: /斯里兰卡|\bsri[\s-]*lanka\b/i },
  { cc: 'NP', re: /尼泊尔|\bnepal\b/i },
  { cc: 'MV', re: /马尔代夫|\bmaldives\b/i },

  { cc: 'AE', re: /阿联酋|阿拉伯联合酋长国|迪拜|\bdubai\b|\bemirates\b|\bu\.a\.e\.?\b/i },
  { cc: 'SA', re: /沙特|\bsaudi\b/i },
  { cc: 'QA', re: /卡塔尔|\bqatar\b/i },
  { cc: 'KW', re: /科威特|\bkuwait\b/i },
  { cc: 'BH', re: /巴林|\bbahrain\b/i },
  { cc: 'OM', re: /阿曼|\boman\b/i },
  { cc: 'IQ', re: /伊拉克|\biraq\b/i },
  { cc: 'IR', re: /伊朗|\biran\b/i },
  { cc: 'IL', re: /以色列|\bisrael\b|\btel[\s-]*aviv\b/i },
  { cc: 'JO', re: /约旦|\bjordan\b/i },
  { cc: 'TR', re: /土耳其|伊斯坦布尔|\bturkey\b|\bturkiye\b|\bistanbul\b/i },

  { cc: 'KZ', re: /哈萨克斯坦|哈萨克|阿拉木图|\bkazakhstan\b|\balmaty\b/i },
  { cc: 'UZ', re: /乌兹别克斯坦|乌兹别克|塔什干|\buzbekistan\b|\btashkent\b/i },

  { cc: 'GB', re: /英国|伦敦|\bunited[\s-]*kingdom\b|\bbritain\b|\bengland\b|\blondon\b/i, codes: ['GB', 'UK'], bare: true },
  { cc: 'DE', re: /德国|法兰克福|柏林|\bgermany\b|\bfrankfurt\b|\bberlin\b/i, bare: true },
  { cc: 'FR', re: /法国|巴黎|\bfrance\b|\bparis\b/i, bare: true },
  { cc: 'NL', re: /荷兰|阿姆斯特丹|\bnetherlands\b|\bholland\b|\bamsterdam\b/i, bare: true },
  { cc: 'IT', re: /意大利|罗马(?!尼亚)|米兰|\bitaly\b|\brome\b|\bmilan\b|\bmilano\b/i },
  { cc: 'ES', re: /西班牙|马德里|\bspain\b|\bmadrid\b/i },
  { cc: 'PT', re: /葡萄牙|里斯本|\bportugal\b|\blisbon\b/i },
  { cc: 'CH', re: /瑞士|苏黎世|\bswitzerland\b|\bzurich\b/i },
  { cc: 'SE', re: /瑞典|斯德哥尔摩|\bsweden\b|\bstockholm\b/i },
  { cc: 'NO', re: /挪威|奥斯陆|\bnorway\b|\boslo\b/i },
  { cc: 'FI', re: /芬兰|赫尔辛基|\bfinland\b|\bhelsinki\b/i },
  { cc: 'DK', re: /丹麦|哥本哈根|\bdenmark\b|\bcopenhagen\b/i },
  { cc: 'IS', re: /冰岛|\biceland\b|\breykjavik\b/i },
  { cc: 'IE', re: /爱尔兰|都柏林|\bireland\b|\bdublin\b/i },
  { cc: 'AT', re: /奥地利|维也纳|\baustria\b|\bvienna\b/i },
  { cc: 'BE', re: /比利时|布鲁塞尔|\bbelgium\b|\bbrussels\b/i },
  { cc: 'PL', re: /波兰|华沙|\bpoland\b|\bwarsaw\b/i },
  { cc: 'CZ', re: /捷克|布拉格|\bczech\w*\b|\bprague\b/i },
  { cc: 'HU', re: /匈牙利|布达佩斯|\bhungary\b|\bbudapest\b/i },
  { cc: 'RO', re: /罗马尼亚|布加勒斯特|\bromania\b|\bbucharest\b/i },
  { cc: 'BG', re: /保加利亚|索非亚|\bbulgaria\b|\bsofia\b/i },
  { cc: 'GR', re: /希腊|雅典|\bgreece\b|\bathens\b/i },
  { cc: 'LU', re: /卢森堡|\bluxembourg\b/i },
  { cc: 'MD', re: /摩尔多瓦|\bmoldova\b/i },
  { cc: 'LT', re: /立陶宛|\blithuania\b|\bvilnius\b/i },
  { cc: 'LV', re: /拉脱维亚|\blatvia\b|\briga\b/i },
  { cc: 'EE', re: /爱沙尼亚|\bestonia\b|\btallinn\b/i },
  { cc: 'RS', re: /塞尔维亚|\bserbia\b|\bbelgrade\b/i },
  { cc: 'HR', re: /克罗地亚|\bcroatia\b|\bzagreb\b/i },
  { cc: 'SI', re: /斯洛文尼亚|\bslovenia\b/i },
  { cc: 'MK', re: /北马其顿|马其顿|\bmacedonia\b/i },
  { cc: 'AL', re: /阿尔巴尼亚|\balbania\b|\btirana\b/i },
  { cc: 'GE', re: /格鲁吉亚|\bgeorgia\b|\btbilisi\b/i },
  { cc: 'AM', re: /亚美尼亚|\barmenia\b|\byerevan\b/i },
  { cc: 'UA', re: /乌克兰|基辅|\bukraine\b|\bkyiv\b|\bkiev\b/i },
  { cc: 'RU', re: /俄罗斯|莫斯科|圣彼得堡|\brussia\b|\bmoscow\b|\bsaint[\s-]*petersburg\b/i },

  {
    cc: 'US',
    re: /美国|美东|美西|硅谷|洛杉矶|圣何塞|西雅图|纽约|达拉斯|芝加哥|凤凰城|迈阿密|\bunited[\s-]*states\b|\blos[\s-]*angeles\b|\bsan[\s-]*jose\b|\bsan[\s-]*diego\b|\bsan[\s-]*francisco\b|\bseattle\b|\bchicago\b|\bdallas\b|\bmiami\b|\bhouston\b|\bnew[\s-]*york\b|\bphoenix\b|\bashburn\b|\bsilicon[\s-]*valley\b/i,
    codes: ['US', 'USA'],
    bare: true,
  },
  { cc: 'CA', re: /加拿大|多伦多|温哥华|蒙特利尔|\bcanada\b|\btoronto\b|\bvancouver\b|\bmontreal\b/i },
  { cc: 'MX', re: /墨西哥|\bmexico\b/i },
  { cc: 'PA', re: /巴拿马|\bpanama\b/i },

  { cc: 'BR', re: /巴西|圣保罗|里约|里約|\bbrazil\b|\bbrasil\b|\bsao[\s-]*paulo\b|\brio\s*de?\s*janeiro\b|\brío\b/i },
  { cc: 'AR', re: /阿根廷|\bargentina\b|\bbuenos[\s-]*aires\b/i },
  { cc: 'CL', re: /智利|圣地亚哥|\bchile\b|\bsantiago\b/i },
  { cc: 'CO', re: /哥伦比亚|\bbogota\b|\bcolombia\b/i },
  { cc: 'PE', re: /秘鲁|利马|\bperu\b|\blima\b/i },
  { cc: 'EC', re: /厄瓜多尔|\becuador\b|\bquito\b/i },
  { cc: 'CR', re: /哥斯达黎加|\bcosta[\s-]*rica\b/i },
  { cc: 'UY', re: /乌拉圭|\buruguay\b|\bmontevideo\b/i },

  { cc: 'AU', re: /澳大利亚|澳洲|悉尼|墨尔本|\baustralia\b|\bsydney\b|\bmelbourne\b/i, bare: true },
  { cc: 'NZ', re: /新西兰|奥克兰|\bnew[\s-]*zealand\b|\bauckland\b/i },
  { cc: 'FJ', re: /斐济|\bfiji\b/i },

  { cc: 'ZA', re: /南非|约翰内斯堡|开普敦|\bsouth[\s-]*africa\b|\bjohannesburg\b|\bcape[\s-]*town\b/i },
  { cc: 'EG', re: /埃及|开罗|\begypt\b|\bcairo\b/i },
  { cc: 'NG', re: /尼日利亚|\bnigeria\b|\blagos\b/i },
  { cc: 'MA', re: /摩洛哥|\bmorocco\b|\bcasablanca\b/i },
  { cc: 'DZ', re: /阿尔及利亚|\balgeria\b/i },
  { cc: 'TN', re: /突尼斯|\btunisia\b/i },
  { cc: 'KE', re: /肯尼亚|\bkenya\b|\bnairobi\b/i },
  { cc: 'MU', re: /毛里求斯|\bmauritius\b/i },
  { cc: 'AO', re: /安哥拉|\bangola\b/i },
  { cc: 'CY', re: /塞浦路斯|\bcyprus\b/i },
]

// 容易撞词的常见英文代码（如 NO=no, IT=it, IS=is, IN=in 等）
const WORD_LIKE_CODES = new Set(['NO', 'IN', 'IT', 'IS', 'AT', 'BE', 'AM', 'LA', 'SA', 'CH', 'CO', 'PA', 'MY'])

// 只收真实协议/技术/常用缩写歧义，避免误拦大批正常 ISO 编号（如 CO/AM/CR/PE 等照常识别）。
// AS=ASN、CF=Cloudflare、CD=CDN、IO=I/O、WS=WebSocket、SS=Shadowsocks、IM=即时通讯、
// SH=上海、GD=广东、SK=SK 电讯、ME/TO/DO/RE=英文词、TV/CC/FM/PM/AI/NA=媒体或缩写。
const AMBIGUOUS_CODES = new Set([
  'AS', 'CF', 'CD', 'IO', 'WS', 'SS', 'IM', 'SH', 'GD', 'SK',
  'ME', 'TO', 'DO', 'RE', 'TV', 'CC', 'FM', 'PM', 'AI', 'NA',
])

// 本脚本生成的大陆名称尾部（城市+运营商），用于区分「杭州电信 CH」与「游戏加速 CH」
const CN_ISP_TAIL_RE = /(?:电信|联通|移动|广电|铁通|教育网|鹏博士|移动网络)$/
const HOME_RE = /家宽|家寬|家庭宽带|家庭寬帶/

// 判断「FLAG 之前的那段」是否像一个入口名（城市 + 已知运营商/云厂商），
// 用于区分本脚本生成的名称与「游戏加速 CH」这类普通名称（含百度云/腾讯云等非电信前缀）
function looksGeneratedPrefix(prefix) {
  const text = String(prefix || '').trim()
  if (!text) return false
  if (CN_ISP_TAIL_RE.test(text)) return true
  for (const [rule] of CLOUD_RULES) if (rule.test(text)) return true
  for (const [rule] of CN_ISP_RULES) if (rule.test(text)) return true
  for (const [rule] of CARRIER_RULES) if (rule.test(text)) return true
  return false
}

const CODE_RULES = (() => {
  const out = []
  for (const entry of REGION_MAP) {
    for (const code of entry.codes || [entry.cc]) {
      const wordLike = WORD_LIKE_CODES.has(code)
      out.push({
        cc: entry.cc,
        // 易撞词代码只认「大写+编号」（NO1/IT2/CH3），且大小写敏感，避免 no.1 / in2 误判
        numbered: new RegExp(`\\b${code}[-_ ]?\\d{1,3}\\b`, wordLike ? '' : 'i'),
        bare: entry.bare && !wordLike ? new RegExp(`\\b${code}\\b`) : null,
      })
    }
  }
  return out
})()

const FLAG_EMOJI_RE = /(?:\uD83C[\uDDE6-\uDDFF]){2}/
const COUNTRY_CODES = new Set(('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW').split(' '))

const INFO_NODE_RE = /traffic|expire|剩余|剩餘|到期|过期|重置|官网|订阅|invalid|失效|失効/i
const ANYCAST_RE = /\bcloudflare\b|\bakamai\b|\bfastly\b|\bcloudfront\b|\bg-?core\b|\bgcorelabs\b|\bincapsula\b|\bimperva\b|\bbunnycdn\b/i

// ==========================================
// 2. 云厂商与运营商规则
// ==========================================
const CLOUD_RULES = [
  // 个人版：只保留国内主要云/IDC、常见海外大云、主要 Anycast/转接短名；其余回退原始 isp/org
  [/\bamazon[\s-]*web[\s-]*services\b|\bamazon[\s-]*technologies\b|\bamazon\b|\baws\b/i, 'AWS'],
  [/\bmicrosoft[\s-]*azure\b|\bazure\b|\bmicrosoft\b/i, 'Azure'],
  [/\bgoogle[\s-]*fiber\b/i, 'Google Fiber'],
  [/\bgoogle[\s-]*cloud\b|\bgoogle\b/i, 'Google Cloud'],
  [/\boracle\b/i, 'Oracle Cloud'],
  [/阿里云|阿里巴巴|\balibaba\b|\baliyun\b|\balicloud\b/i, '阿里云'],
  [/腾讯云|腾讯|\btencent\b|\bqcloud\b|安慧桥|\banhuiqiao\b|\bas45090\b/i, '腾讯云'],
  [/华为云|华为|\bhuawei\b|\bhuaweicloud\b/i, '华为云'],
  [/百度|\bbaidu\b|\bbaidubce\b/i, '百度云'],
  [/金山云|\bkingsoft\b|\bksyun\b/i, '金山云'],
  [/京东云|\bjd[\s-]*cloud\b|\bjdcloud\b/i, '京东云'],
  [/火山引擎|字节跳动|\bvolcengine\b|\bvolcano[\s-]*engine\b|\bbytedance\b/i, '火山引擎'],
  [/优刻得|\bucloud\b/i, 'UCloud'],
  [/青云|\bqingcloud\b/i, '青云'],
  [/天翼云|\bctyun\b/i, '天翼云'],
  [/移动云|\bchina[\s-]*mobile[\s-]*cloud\b/i, '移动云'],
  [/联通云|沃云|\bunicom[\s-]*cloud\b/i, '联通云'],
  [/世纪互联|\b21vianet\b/i, '世纪互联'],
  [/网宿|\bwangsu\b|\bchinanetcenter\b/i, '网宿'],
  [/\bdigitalocean\b/i, 'DigitalOcean'],
  [/\bvultr\b|\bchoopa\b|\bconstant[\s-]*company\b/i, 'Vultr'],
  [/\blinode\b|\bakamai[\s-]*connected[\s-]*cloud\b/i, 'Linode'],
  [/\bhetzner\b/i, 'Hetzner'],
  [/\bovh\b/i, 'OVH'],
  [/\bcontabo\b/i, 'Contabo'],
  [/\brackspace\b/i, 'Rackspace'],
  [/\bscaleway\b/i, 'Scaleway'],
  [/\bibm\b|\bsoftlayer\b/i, 'IBM Cloud'],
  [/\bzenlayer\b/i, 'Zenlayer'],
  [/\bhurricane[\s-]*electric\b|\bhe\.net\b/i, 'Hurricane Electric'],
  [/\bcogent\b/i, 'Cogent'],
  [/\btelia\b|\barelion\b/i, 'Telia'],
  [/\bgtt\b/i, 'GTT'],
  [/\bg-?core\b|\bgcorelabs\b/i, 'Gcore'],
  [/\bcloudflare\b/i, 'Cloudflare'],
  [/\bakamai\b/i, 'Akamai'],
  [/\bfastly\b/i, 'Fastly'],
  [/曙光|中科方德|\bsugon\b/i, '曙光云'],
  [/易现实|亿恩科技|\byien\b/i, '亿恩'],
  [/白丝云|\bbagevent\b/i, 'Bagevent'],
  [/光速云|\bguangsu\b/i, '光速云'],
  [/恒创科技|\bhenghost\b/i, '恒创科技'],
  [/微基智能|\bwiki[\s-]*intel\b/i, '微基智能'],
  [/UU云|\buucloud\b/i, 'UU云'],
  [/纵横数据|\bzongheng\b/i, '纵横数据'],
  [/杰瑞云|\bjierui\b/i, '杰瑞云'],
  [/名前智能|\bmingqian\b/i, '名前智能'],
  [/井顶云|\bjingding\b/i, '井顶云'],
  [/共创云|\bgongchuang\b/i, '共创云'],
  [/腾正科技|\bthznet\b/i, '腾正科技'],
  [/快网|\bkuaiwang\b/i, '快网'],
  [/企商在线|\bbizonline\b/i, '企商在线'],
  [/景安网络|\bjingan\b/i, '景安网络'],
  [/美橙互联|\bcndns\b/i, '美橙互联'],
  [/华夏名网|\bsudu\.cn\b/i, '华夏名网'],
  [/数据思维|\bdata[\s-]*think\b/i, '数据思维'],
  [/江苏无锡IDC|无锡IDC|无锡机房|\bwuxi[\s-]*(?:idc|dc)\b/i, '无锡IDC'],
  [/北京卓望|\bzhuowang\b/i, '卓望'],
  [/云硕|\byunshuo\b/i, '云硕'],
  [/蓝队云|\blandui\b/i, '蓝队云'],
  [/云南蓝队|\byunnan[\s-]*landui\b/i, '蓝队云'],
  [/浩瀚云|\bhaohan\b/i, '浩瀚云'],
  [/共享云|\bgongxiang\b/i, '共享云'],
  [/\bionos\b|\b1&1\b/i, 'IONOS'],
  [/\bovh[\s-]*cloud\b/i, 'OVHcloud'],
  [/\bbunnycdn\b|\bbunny\.?net\b/i, 'BunnyCDN'],
]

const CN_ISP_RULES = [
  [/长城宽带|鹏博士|\bgreat[\s-]*wall[\s-]*broadband\b|\bgwbn\b|\bdr\.?[\s-]*peng\b|\bdrpeng\b|\bpengnet\b/i, '鹏博士'],
  [/中国电信|\bchina[\s-]*telecom\b|\bchinanet\b|\bctgnet\b/i, '电信'],
  [/中国联通|\bchina[\s-]*unicom\b|\bchina169\b|\bcncgroup\b|\bcucc\b|\bunicom\b(?![\s-]*global)/i, '联通'],
  [/中国移动|\bchina[\s-]*mobile\b|\bcmnet\b|\bcmcc\b|\bcmi\b/i, '移动'],
  [/中国广电|中国广播电视|\bchina[\s-]*broadnet\b/i, '广电'],
  [/中国铁通|\bchina[\s-]*tietong\b|\bchina[\s-]*railcom\b/i, '铁通'],
  [/中国教育和科研|\bchina[\s-]*education[\s-]*and[\s-]*research\b|\bcernet\b/i, '教育网'],
]

const CARRIER_RULES = [
  [/\bcomcast\b/i, 'Comcast'],
  [/\bat&t\b|\batt[\s-]*(services|internet|corp|enterprises)\b/i, 'AT&T'],
  [/\bverizon\b/i, 'Verizon'],
  [/\bt-mobile\b/i, 'T-Mobile'],
  [/\bspectrum\b|\bcharter[\s-]*communications\b/i, 'Spectrum'],
  [/\bcenturylink\b|\blumen\b/i, 'Lumen'],
  [/\btelefonica\b|\bmovistar\b/i, 'Telefonica'],
  [/\bdeutsche[\s-]*telekom\b|\bt-online\b/i, 'Deutsche Telekom'],
  [/\bvodafone\b/i, 'Vodafone'],
  [/\bbritish[\s-]*telecom\w*\b|\bbt[\s-]*(group|internet|broadband)\b|\bbtnet\b/i, 'BT'],
  [/\borange\b(?![\s-]*(county|city|park|beach|coast|unified|walk|grove))/i, 'Orange'],
  [/\btelecom[\s-]*argentina\b/i, 'Telecom Argentina'],
  [/\bnippon[\s-]*telegraph\b|\bntt\b/i, 'NTT'],
  [/\bkddi\b/i, 'KDDI'],
  [/\bsoftbank\b/i, 'SoftBank'],
  [/\biij\b/i, 'IIJ'],
  [/\bsakura[\s-]*internet\b/i, 'SAKURA'],
  [/\bsk[\s-]*broadband\b|\bskt\b/i, 'SK Broadband'],
  [/\bkorea[\s-]*telecom\b|\bkt[\s-]*corp\w*\b/i, 'KT'],
  [/\blg[\s-]*uplus\b|\bdacom\b/i, 'LG U+'],
  [/\bpccw\b|\bhkt\b|\bhong[\s-]*kong[\s-]*telecom\b/i, 'HKT'],
  [/\bhgc\b/i, 'HGC'],
  [/\bwtt\b/i, 'WTT'],
  [/\bsingtel\b/i, 'Singtel'],
  [/\bstarhub\b/i, 'StarHub'],
  [/\bm1[\s-]*limited\b/i, 'M1'],
  [/\bchunghwa\b|\bhinet\b/i, '中华电信'],
  [/\bfar[\s-]*eastone\b/i, '远传电信'],
  [/\btaiwan[\s-]*mobile\b/i, '台湾大哥大'],
  [/\bso-?net\b/i, 'So-net'],
]

const CC_SHORT_NAME = { HK: '香港', MO: '澳门', TW: '台湾' }
const IPAPI_FIELDS = 'status,message,query,country,countryCode,city,regionName,isp,org,as,asname,mobile,proxy,hosting'
const IPAPI_BATCH_URL = 'http://ip-api.com/batch'
const IPAPI_SINGLE_URL = 'http://ip-api.com/json/{{server}}'
const DOH_DEFAULT_URL = 'https://dns.alidns.com/resolve'
// 容器环境可用的两个备用 DoH：自建 DoH（仅 RFC8484 wireformat）+ 公共 JSON DoH
const DOH_FALLBACK_URLS = [
  'https://e6668167.new.tg/dns-query',
  'https://doh.seby.io/dns-query',
]
// 备用 HTTP DNS（DNSPod）：DoH 全部不可用或遇到分线解析无 A 记录时兜底
const DNS_HTTP_FALLBACK_URL = 'http://119.29.29.29/d?type=A&dn={{domain}}'
const USER_AGENT = 'Sub-Store-Entrance-ISP-Checker/3.0'
// 429 / 配额退避预算：整次 operator 共享累计上限，避免脚本长时间挂起
const MAX_429_RETRIES = 2 // 单个请求最多重试次数
const MAX_429_TOTAL_RETRIES = 4 // 整轮最多 429 重试次数
const MAX_429_WAIT_MS = 90000 // 整轮累计等待上限
const MAX_429_TTL_SECONDS = 60 // 恢复 TTL 超过此值直接放弃（不截短、不提前重试）

// ==========================================
// 3. 核心主入口 operator
// ==========================================
async function operator(proxies = [], targetPlatform, context) {
  const $ = $substore
  const args = typeof $arguments !== 'undefined' && $arguments ? $arguments : {}
  const cache = typeof scriptResourceCache !== 'undefined' ? scriptResourceCache : null

  const timeout = int(args.timeout, 5000, 1000, 120000)
  const retries = int(args.retries, 1, 0, 10)
  const concurrency = int(args.concurrency, 5, 1, 64)
  const lang = String(args.lang || 'zh-CN')
  const keepOriginal = bool(args.keep_original, true)
  const regionEnabled = bool(args.region, true)
  const emojiFallback = bool(args.emoji_fallback, true)
  const numberEnabled = bool(args.number, true)
  const numberSep = args.number_sep === undefined ? ' ' : String(args.number_sep)

  const customApi = args.api ? String(args.api) : ''
  const batchEnabled = customApi ? false : bool(args.batch, true)
  const batchSize = int(args.batch_size, 100, 1, 100)
  const rateLimit = int(args.rate_limit, batchEnabled ? 15 : 40, 1, 1000)

  const dnsEnabled = customApi ? false : bool(args.dns, true)
  const dohUrl = String(args.doh || DOH_DEFAULT_URL)
  const dohEnabled = dnsEnabled && !/^(off|none|false|0)$/i.test(dohUrl)
  // doh_fallback=true 启用内置两个备用 DoH；也可用 doh_fallbacks 传逗号分隔 URL 自定义
  const customDohFallbacks = args.doh_fallbacks == null ? '' : String(args.doh_fallbacks).trim()
  const dohFallbacks = (customDohFallbacks
    ? customDohFallbacks.split(/[\s,]+/).map(item => item.trim())
    : bool(args.doh_fallback, false) ? DOH_FALLBACK_URLS : []
  ).filter(item => /^https?:\/\//i.test(item))
  // dns_fallback=true 使用内置 DNSPod HTTP DNS；也支持带 {{domain}} 占位符的自定义 URL
  const dnsFallbackRaw = args.dns_fallback == null ? '' : String(args.dns_fallback).trim()
  const dnsFallback = /^(true|1|yes|on|default)$/i.test(dnsFallbackRaw) ? DNS_HTTP_FALLBACK_URL : dnsFallbackRaw

  const cacheEnabled = bool(args.cache, true) && !!cache
  const cacheTtl = int(args.cache_ttl, 300, 60, 2592000) * 1000
  // 每轮只把改动过的 body/DNS 汇总成一条记录写一次，避免 scriptResourceCache 写放大
  const cacheStore = createCacheStore(cache, cacheEnabled)
  const bodyKeyOf = target => bodyCacheKey(target, { batchEnabled, customApi, lang, dnsEnabled, dohUrl })

  const stats = { total: proxies.length, renamed: 0, cached: 0, failed: 0, unknown: 0, requests: 0, dns: 0 }
  const nameParts = new Map()

  // 1. 过滤与识别目标节点
  const targets = []
  for (const proxy of proxies) {
    if (!proxy || !proxy.server || !proxy.name) continue
    const originalName = String(proxy.name)
    if (INFO_NODE_RE.test(originalName)) continue
    const flag = regionCode(regionFlag(originalName, emojiFallback))
    if (!flag) {
      // 识别不出落地代码时保留原名：绝不改写成「城市+运营商」这种丢掉落地的名字
      stats.unknown++
      continue
    }
    targets.push({ proxy, originalName, flag })
  }
  if (stats.unknown && !keepOriginal) {
    $.info(`[识别] ${stats.unknown} 个节点无法识别落地代码，保留原名（不丢落地信息）`)
  }

  // 2. 清洗目标地址并检查缓存
  const queryOf = new Map()
  const pending = new Map()
  for (const item of targets) {
    const rawTarget = String(item.proxy.server)
    const target = cleanServer(rawTarget)
    item.target = target
    if (!queryOf.has(target)) queryOf.set(target, null)
  }

  for (const target of queryOf.keys()) {
    const hit = cacheStore.enabled ? cacheStore.get(bodyKeyOf(target)) : null
    if (hit && typeof hit === 'object') {
      queryOf.set(target, hit)
      stats.cached++
    } else {
      pending.set(target, true)
    }
  }

  // 3. DNS 解析与批量/单条网络查询
  const limiter = makeLimiter(rateLimit, ms => $.wait(ms))
  // 整轮共享的 429 预算：等待时间与重试次数都算在同一个池子里
  const rateState = { waitMs: 0, retries: 0, exhausted: false }
  const pendingList = [...pending.keys()]

  if (pendingList.length) {
    const resolvedIp = new Map()
    if (dnsEnabled) {
      const domains = pendingList.filter(t => !isIP(t))
      if (domains.length) {
        $.info(`[DNS] 解析 ${domains.length} 个域名入口（${dohEnabled ? `DoH ${dohUrl}` : '备用 DNS'}${dnsFallback ? (dohEnabled ? '，失败后回退备用 DNS' : '') : ''}）`)
        await pool(domains, concurrency, async domain => {
          try {
            const ip = await resolveDoh(domain)
            if (ip) resolvedIp.set(domain, ip)
          } catch (error) {
            // DoH 失败绝不把域名交给明文 ip-api 单条端点：境外解析会把国内入口判成境外
            $.error(`[DNS] ${domain} 解析失败，跳过该入口（不发明文单条查询）: ${msg(error)}`)
          }
        })
      }
    }

    const queryTargetOf = new Map()
    for (const server of pendingList) {
      if (isIP(server)) queryTargetOf.set(server, server)
      else if (resolvedIp.has(server)) queryTargetOf.set(server, resolvedIp.get(server))
      else if (!dnsEnabled) queryTargetOf.set(server, server)
      // dns=true 但 DoH 没解析出 IP：不查询（避免明文泄露域名 + 缓存污染）
    }

    const batchServers = []
    const singleServers = []
    for (const server of pendingList) {
      if (!queryTargetOf.has(server)) continue
      if (batchEnabled && isIPv4(queryTargetOf.get(server))) batchServers.push(server)
      else singleServers.push(server)
    }

    // 批量端点
    if (batchServers.length) {
      const ipList = [...new Set(batchServers.map(s => queryTargetOf.get(s)))]
      const chunks = chunk(ipList, batchSize)
      $.info(`[查询] 批量端点 ${ipList.length} 个 IP / ${chunks.length} 次请求（限流 ${rateLimit}/分钟）`)
      const bodyByIp = new Map()
      for (const group of chunks) {
        try {
          const list = await queryBatch(group)
          group.forEach((ip, index) => bodyByIp.set(ip, list[index]))
        } catch (error) {
          $.error(`[查询] 批量请求失败（${group.length} 个 IP）: ${msg(error)}`)
        }
      }
      for (const server of batchServers) {
        storeBody(server, bodyByIp.get(queryTargetOf.get(server)))
      }
    }

    // 单条端点
    if (singleServers.length) {
      const fallbackDomains = singleServers.filter(server => !isIP(queryTargetOf.get(server))).length
      if (fallbackDomains) {
        $.info(`[查询] ${fallbackDomains} 个域名入口因关闭 DoH 交给 ip-api 单条端点解析，结果不写缓存`)
      }
      if (singleServers.length > fallbackDomains) {
        $.info(`[查询] 单条端点 ${singleServers.length - fallbackDomains} 个目标（限流 ${rateLimit}/分钟）`)
      }
      await pool(singleServers, batchEnabled ? Math.min(concurrency, 3) : concurrency, async server => {
        const target = queryTargetOf.get(server)
        // 批量模式下的单条查询只是兜底（域名会被境外 GeoDNS 解析），不写缓存；
        // 单条/自定义 api 模式本身就是配置来源，域名结果照常缓存
        const cacheable = isIP(target) || !batchEnabled
        try {
          storeBody(server, await querySingle(target), { cache: cacheable })
        } catch (error) {
          $.error(`[查询] ${server} 失败: ${msg(error)}`)
        }
      })
    }
  }

  // 4. 重命名处理
  const failedTargets = new Set()
  for (const item of targets) {
    const body = queryOf.get(item.target)
    if (!body) {
      if (!failedTargets.has(item.target)) {
        failedTargets.add(item.target)
        stats.failed++
      }
      continue
    }
    if (body.status === 'fail') {
      if (!failedTargets.has(item.target)) {
        failedTargets.add(item.target)
        stats.failed++
        $.error(`[${item.originalName}] ${item.target} 查询失败: ${body.message || '未知原因'}`)
      }
      continue
    }

    const provider = classifyProvider(body)
    const prefix = regionPrefix(body, provider, regionEnabled)
    const entranceName = `${prefix}${provider} ${item.flag}`.replace(/\s+/g, ' ').trim()
    const mainland = String(body.countryCode || '').toUpperCase() === 'CN'
    const base = mainland ? entranceName : item.flag
    if (!base) continue

    const suffix = originalMarkers(item.originalName, base, numberSep, item.flag) ||
      originalMarkers(item.originalName, entranceName, numberSep, item.flag)
    const name = suffix ? `${base} ${suffix}` : base

    item.proxy.name = name
    nameParts.set(item.proxy, { base, suffix })
    stats.renamed++
    if (body.proxy === true) $.info(`[${item.originalName}] 入口本身被标记为代理/VPN 出口`)
    $.info(`[${item.originalName}] ${name}`)
  }

  // 5. 重名节点编号
  if (numberEnabled) numberDuplicates(proxies, numberSep, nameParts)

  $.info(
    `[汇总] 节点 ${stats.total} / 改名 ${stats.renamed} / 命中缓存 ${stats.cached} / 查询失败 ${stats.failed} / DoH ${stats.dns} / HTTP 请求 ${stats.requests}` +
      (stats.unknown ? ` / 无落地码保留原名 ${stats.unknown}` : '')
  )

  // 6. 本轮所有 body/DNS 变更汇总成一次缓存写入（scriptResourceCache 单 key set）
  cacheStore.flush()

  return proxies

  // ------------------------------------------
  // 辅助上下文函数
  // ------------------------------------------
  function storeBody(target, body, options = {}) {
    if (!body || typeof body !== 'object') return
    queryOf.set(target, body)
    if (!cacheStore.enabled || options.cache === false) return
    const ttl = body.status === 'fail' ? Math.min(cacheTtl, 60000) : cacheTtl
    cacheStore.set(bodyKeyOf(target), body, ttl)
  }

  async function resolveDoh(domain) {
    const dohEndpoints = (dohEnabled ? [dohUrl] : []).concat(dohFallbacks)
    const key = `isp-flag:dns:${hash(`${dohEndpoints.join('|')}|${dnsFallback}`)}:${domain}`
    const cached = cacheStore.get(key)
    if (typeof cached === 'string' && cached) return cached
    let lastError

    if (dohFallbacks.length) {
      // 配置了备用 DoH：所有 DoH 同时查询，谁先返回可用 A 记录就用谁
      if (dohEndpoints.length) {
        try {
          const result = await raceDoh(domain, dohEndpoints, Math.min(timeout, 3000))
          if (result.endpoint !== dohUrl) {
            $.info(`[DNS] ${domain} 由备用 DoH 解析到 ${result.ip}（${result.endpoint}）`)
          }
          if (typeof cached === 'string' && cached && cached !== result.ip) {
            $.info(`[DNS] ${domain} 入口 IP 漂移: ${cached} -> ${result.ip}`)
          }
          cacheStore.set(key, result.ip, cacheTtl)
          return result.ip
        } catch (error) {
          lastError = error
        }
      }
    } else if (dohEnabled) {
      const url = `${dohUrl}${dohUrl.includes('?') ? '&' : '?'}name=${encodeURIComponent(domain)}&type=A`
      const attempts = Math.max(1, retries + 1)
      for (let attempt = 0; attempt < attempts; attempt++) {
        if (attempt > 0) await $.wait(300 * attempt)
        try {
          const res = await $.http.get({ url, timeout, headers: { 'user-agent': USER_AGENT, accept: 'application/dns-json' } })
          stats.dns++
          const status = Number(res?.statusCode ?? res?.status ?? 0)
          if (status && (status < 200 || status >= 300)) throw new Error(`HTTP ${status}`)
          const data = parseJson(res)
          if (!data || typeof data !== 'object') throw new Error('DoH 返回内容不是 JSON')
          const answers = Array.isArray(data.Answer) ? data.Answer : []
          const ips = []
          for (const answer of answers) {
            const value = String(answer && answer.data != null ? answer.data : '')
            if (isIPv4(value)) ips.push(value)
          }
          if (!ips.length) throw new Error(`DoH 无 A 记录（Status=${data.Status === undefined ? '?' : data.Status}）`)
          ips.sort(compareIPv4)
          const ip = ips[0]
          // 与上次缓存不一致时提示入口 IP 漂移
          if (typeof cached === 'string' && cached && cached !== ip) {
            $.info(`[DNS] ${domain} 入口 IP 漂移: ${cached} -> ${ip}`)
          }
          cacheStore.set(key, ip, cacheTtl)
          return ip
        } catch (error) {
          lastError = error
        }
      }
    }
    // DoH 全部失败（含分线域名无 A 记录）时的可选兜底：HTTP DNS API
    if (dnsFallback) {
      try {
        const ip = await resolveHttpDns(domain)
        $.info(`[DNS] ${domain} DoH 未拿到结果，备用 HTTP DNS 解析到 ${ip}`)
        if (typeof cached === 'string' && cached && cached !== ip) {
          $.info(`[DNS] ${domain} 入口 IP 漂移: ${cached} -> ${ip}`)
        }
        cacheStore.set(key, ip, cacheTtl)
        return ip
      } catch (error) {
        lastError = new Error(`${dohEndpoints.length ? msg(lastError || 'DoH 解析失败') + '；' : ''}备用 DNS 失败: ${msg(error)}`)
      }
    }
    // 失败不写缓存（避免负缓存放大写入，也让下一轮能重新解析）
    throw lastError || new Error(dohEndpoints.length ? 'DoH 解析失败' : '未启用可用的 DNS 解析方式')
  }

  async function raceDoh(domain, endpoints, requestTimeout) {
    return await new Promise((resolve, reject) => {
      let remaining = endpoints.length
      let lastError
      for (const endpoint of endpoints) {
        queryDohEndpoint(endpoint, domain, requestTimeout).then(ip => {
          resolve({ ip, endpoint })
        }).catch(error => {
          lastError = error
          remaining--
          if (remaining === 0) reject(lastError || new Error('所有 DoH 均解析失败'))
        })
      }
    })
  }

  async function queryDohEndpoint(endpoint, domain, requestTimeout = timeout) {
    let jsonError
    try {
      const url = `${endpoint}${endpoint.includes('?') ? '&' : '?'}name=${encodeURIComponent(domain)}&type=A`
      const res = await $.http.get({ url, timeout: requestTimeout, headers: { 'user-agent': USER_AGENT, accept: 'application/dns-json' } })
      stats.dns++
      const status = Number(res?.statusCode ?? res?.status ?? 0)
      if (status && (status < 200 || status >= 300)) throw new Error(`HTTP ${status}`)
      const data = parseJson(res)
      if (!data || typeof data !== 'object') throw new Error('DoH 返回内容不是 JSON')
      const answers = Array.isArray(data.Answer) ? data.Answer : []
      const ips = []
      for (const answer of answers) {
        const value = String(answer && answer.data != null ? answer.data : '')
        if (isIPv4(value)) ips.push(value)
      }
      if (!ips.length) throw new Error(`DoH 无 A 记录（Status=${data.Status === undefined ? '?' : data.Status}）`)
      ips.sort(compareIPv4)
      return ips[0]
    } catch (error) {
      jsonError = error
    }
    // 仅当 JSON API 被该端点拒绝/返回非 JSON 时再尝试 RFC8484 wireformat；
    // 超时或已明确无 A 记录就不重复等一次
    const jsonMessage = msg(jsonError)
    if (!/^(HTTP 4\d\d\b|DoH 返回内容不是 JSON)/.test(jsonMessage)) throw jsonError
    try {
      return await queryWireDoh(endpoint, domain, requestTimeout)
    } catch (wireError) {
      throw new Error(`${jsonMessage}；wireformat 失败: ${msg(wireError)}`)
    }
  }

  async function queryWireDoh(endpoint, domain, requestTimeout = timeout) {
    const query = encodeDnsQuery(domain)
    const encoded = query.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    const url = `${endpoint}${endpoint.includes('?') ? '&' : '?'}dns=${encoded}`
    const res = await $.http.get({
      url,
      timeout: requestTimeout,
      headers: { 'user-agent': USER_AGENT, accept: 'application/dns-message' },
      encoding: null,
      'binary-mode': true,
    })
    stats.dns++
    const status = Number(res?.statusCode ?? res?.status ?? 0)
    if (status && (status < 200 || status >= 300)) throw new Error(`HTTP ${status}`)
    const raw = res?.bodyBytes ?? res?.body ?? res?.data ?? res
    const ips = parseDnsARecords(raw)
    if (!ips.length) throw new Error('wireformat DoH 无 A 记录')
    ips.sort(compareIPv4)
    return ips[0]
  }

  async function resolveHttpDns(domain) {
    if (!/\{\{\s*(domain|name)\s*\}\}/.test(dnsFallback)) {
      throw new Error('dns_fallback 必须包含 {{domain}} 占位符')
    }
    const url = dnsFallback.replace(/\{\{\s*(domain|name)\s*\}\}/g, encodeURIComponent(domain))
    const res = await $.http.get({ url, timeout, headers: { 'user-agent': USER_AGENT } })
    stats.dns++
    const status = Number(res?.statusCode ?? res?.status ?? 0)
    if (status && (status < 200 || status >= 300)) throw new Error(`HTTP ${status}`)
    const raw = res?.body ?? res?.data ?? res
    const text = typeof raw === 'string' ? raw : ''
    const data = typeof raw === 'object' && raw ? raw : parseJson({ body: text })
    const ips = []
    const push = value => {
      const item = String(value == null ? '' : value).trim().replace(/^"|"$/g, '')
      if (isIPv4(item)) ips.push(item)
    }
    if (Array.isArray(data)) {
      for (const entry of data) push(entry && typeof entry === 'object' ? entry.data ?? entry.ip ?? entry : entry)
    } else if (data && typeof data === 'object') {
      if (Array.isArray(data.Answer)) for (const answer of data.Answer) push(answer && answer.data)
      if (Array.isArray(data.ips)) for (const value of data.ips) push(value)
      if (data.ip != null) push(data.ip)
      if (data.data != null) push(data.data)
    }
    if (!ips.length && text) {
      for (const part of text.trim().split(/[;,\s]+/)) push(part)
    }
    if (!ips.length) throw new Error('备用 DNS 无 A 记录')
    ips.sort(compareIPv4)
    return ips[0]
  }

  async function queryBatch(ips) {
    const url = `${IPAPI_BATCH_URL}?fields=${IPAPI_FIELDS}&lang=${encodeURIComponent(lang)}`
    const res = await request('post', {
      url,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(ips),
    })
    const data = parseJson(res)
    if (!Array.isArray(data)) throw new Error('批量端点返回的不是数组')
    const byQuery = new Map()
    for (const entry of data) if (entry && entry.query) byQuery.set(String(entry.query), entry)
    return ips.map(ip => byQuery.get(ip) || null)
  }

  async function querySingle(target) {
    const template = customApi || `${IPAPI_SINGLE_URL}?fields=${IPAPI_FIELDS}&lang={{lang}}`
    const encoded = isIP(target) ? target : encodeURIComponent(target)
    const url = template
      .replace(/\{\{\s*proxy\.server\s*\}\}/g, encoded)
      .replace(/\{\{\s*server\s*\}\}/g, encoded)
      .replace(/\{\{\s*lang\s*\}\}/g, encodeURIComponent(lang))
    const res = await request('get', { url })
    const data = parseJson(res)
    if (!data || typeof data !== 'object') throw new Error('返回内容不是 JSON')
    return data
  }

  async function request(method, options) {
    let attempt = 0
    let rateLimited = 0
    for (;;) {
      // 配额恢复时间过长时已标记 exhausted：后续请求立刻失败，不再重复等待
      if (rateState.exhausted) throw new Error('ip-api 配额已用尽，本轮跳过该请求')
      await limiter.acquire()
      // acquire 可能等待过惩罚时间，期间其它并发请求可能已判定配额耗尽
      if (rateState.exhausted) throw new Error('ip-api 配额已用尽，本轮跳过该请求')
      let res
      stats.requests++
      try {
        res = await $.http[method]({
          timeout,
          ...options,
          headers: { 'user-agent': USER_AGENT, ...(options.headers || {}) },
        })
      } catch (error) {
        if (attempt++ < retries) {
          await $.wait(500 * attempt)
          continue
        }
        throw error
      }
      const status = Number(res?.statusCode ?? res?.status ?? 0)
      const ttl = Number(header(res, 'x-ttl'))
      const remaining = Number(header(res, 'x-rl'))
      const ttlSeconds = Number.isFinite(ttl) && ttl > 0 ? ttl : 0
      const quotaEmpty = Number.isFinite(remaining) && remaining <= 0 && ttlSeconds > 0
      if (status === 429) {
        // 恢复 TTL 过长：直接终止本轮，不截短 TTL 提前重试，也不让其它节点继续等
        if (ttlSeconds > MAX_429_TTL_SECONDS) {
          rateState.exhausted = true
          $.error(`[限流] ip-api 配额需 ${ttlSeconds}s 恢复，终止本轮剩余查询`)
          throw new Error(`429 配额恢复需 ${ttlSeconds}s`)
        }
        // 429 单独计数：单请求与整轮都有硬上限，等待时间记在整轮共享预算里
        const waitMs = (ttlSeconds ? ttlSeconds + 1 : 60) * 1000
        rateLimited++
        const allowed =
          rateLimited <= MAX_429_RETRIES &&
          rateState.retries < MAX_429_TOTAL_RETRIES &&
          rateState.waitMs + waitMs <= MAX_429_WAIT_MS
        if (allowed) {
          rateState.retries++
          rateState.waitMs += waitMs
          limiter.penalize(waitMs / 1000)
          $.info(
            `[限流] 收到 429，等待 ${waitMs / 1000}s 后重试（本轮剩余预算 ${Math.round((MAX_429_WAIT_MS - rateState.waitMs) / 1000)}s）`
          )
          continue
        }
        rateState.exhausted = true
        throw new Error('429 请求过于频繁，本轮等待预算已用尽')
      }
      // HTTP 200 但余量为 0：短 TTL 暂停后重试；长 TTL 保留当前成功结果并停止后续查询
      if (quotaEmpty) {
        if (ttlSeconds > MAX_429_TTL_SECONDS) {
          rateState.exhausted = true
          $.error(`[限流] ip-api 配额需 ${ttlSeconds}s 恢复，终止本轮剩余查询`)
        } else {
          const waitMs = (ttlSeconds + 1) * 1000
          rateLimited++
          const allowed =
            rateLimited <= MAX_429_RETRIES &&
            rateState.retries < MAX_429_TOTAL_RETRIES &&
            rateState.waitMs + waitMs <= MAX_429_WAIT_MS
          if (allowed) {
            rateState.retries++
            rateState.waitMs += waitMs
            limiter.penalize(waitMs / 1000)
            $.info(`[限流] 配额用尽，暂停 ${ttlSeconds + 1}s 后重试`)
            continue
          }
        }
      }
      if (status && (status < 200 || status >= 300)) {
        if (attempt++ < retries) {
          await $.wait(500 * attempt)
          continue
        }
        throw new Error(`HTTP ${status}`)
      }
      return res
    }
  }

  function pool(items, limit, worker) {
    let index = 0
    const run = async () => {
      while (index < items.length) {
        const current = items[index++]
        try {
          await worker(current)
        } catch (error) {
          $.error(`[任务] ${msg(error)}`)
        }
      }
    }
    return Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, run))
  }
}

// ==========================================
// 4. 辅助函数：分类、解析与格式化
// ==========================================
function bodyCacheKey(target, options = {}) {
  const { batchEnabled = true, customApi = '', lang = 'zh-CN', dnsEnabled = false, dohUrl = '' } = options
  // v4：按真实来源（批量 / 单条 / 自定义 api）与 DNS 策略隔离；同时换版本号，
  // 让旧版 v3 里可能是「单条兜底」写下的境外解析域名键彻底失效
  const source = batchEnabled ? `batch:${IPAPI_BATCH_URL}` : `single:${customApi || IPAPI_SINGLE_URL}`
  const dns = dnsEnabled ? `doh:${hash(dohUrl)}` : 'dns:off'
  return `isp-flag:v4:${hash(`${source}:${lang}:${dns}`)}:${target}`
}

function regionPrefix(info, provider, regionEnabled) {
  if (!regionEnabled) return ''
  const asText = [info.isp, info.org, info.as, info.asname].filter(Boolean).join(' ')
  if (ANYCAST_RE.test(asText)) return ''
  if (provider === '百度云') return ''
  const cc = String(info.countryCode || '').toUpperCase()
  if (cc === 'CN') {
    let city = String(info.city || info.regionName || '')
      .replace(/(特别行政区|自治区|省|市|区|县)$/i, '')
      .trim()
    // 修复安慧桥等机房区域直接作为城市名的问题
    if (/安慧桥|\banhuiqiao\b/i.test(city)) city = '北京'
    return city
  }
  if (CC_SHORT_NAME[cc]) return `${CC_SHORT_NAME[cc]} `
  const country = String(info.country || '').trim()
  return country ? `${country} ` : ''
}

function classifyProvider(info) {
  const text = [info.isp, info.org, info.as, info.asname].filter(Boolean).join(' ')
  if (text) {
    // 云厂商优先（China Mobile Cloud / 腾讯 + 骨干 ISP 仍要保留云标签）；
    // 地名类云规则已收紧，不会再把「中国电信云南」判成蓝队云
    for (const [rule, name] of CLOUD_RULES) if (rule.test(text)) return name
    for (const [rule, name] of CN_ISP_RULES) if (rule.test(text)) return name
    for (const [rule, name] of CARRIER_RULES) if (rule.test(text)) return name
  }
  if (info.mobile === true) return '移动网络'
  const named = String(info.org || info.isp || info.asname || '').trim()
  if (named) return named.slice(0, 24).trim()
  if (info.hosting === true) return '云厂商'
  return '未知运营商'
}

function regionFlag(name, emojiFallback = true) {
  const text = String(name || '')
  // 关键词优先：可纠正错旗和覆盖尾部无关短码 (如「美国 洛杉矶 CF」)
  // CN 例外：关键词只做最后兜底，否则「中国电信 US01」「🇯🇵 中国电信」会被判成 CN
  for (const entry of REGION_MAP) {
    if (entry.cc === 'CN') continue
    if (entry.re.test(text)) return ccFlag(entry.cc)
  }

  // 识别本脚本生成的压缩格式（兼容历史的小写代码，如「杭州电信 hk」「is H 0.2」）
  const compact = text.match(/(?:^| )([A-Za-z]{2})(?:[-_ ]\d{1,3})?(?: (🏠|[Hh]))?(?: \d+(?:\.\d+)?)?$/)
  if (compact) {
    const token = compact[1]
    const upper = token.toUpperCase()
    const code = upper === 'UK' ? 'GB' : upper
    const prefix = compact.index > 0 ? text.slice(0, compact.index).trim() : ''
    // 只有「城市/运营商 + FLAG」这种本脚本生成的名称才算 generated（百度云/腾讯云等也算）
    const generated = !!prefix && looksGeneratedPrefix(prefix)
    // 整个名字就是一个两位代码（历史小写 compact 如「hk」）
    const whole = !prefix && text.trim().length === 2
    // 显式旧格式标记（H / 🏠）足以证明是历史紧凑名，允许小写代码与易撞词（is H 0.2）
    const explicit = !!compact[2]
    const upperCase = token === upper
    if (
      COUNTRY_CODES.has(code) &&
      !AMBIGUOUS_CODES.has(code) &&
      (!WORD_LIKE_CODES.has(code) || generated || explicit) &&
      (upperCase || generated || whole || explicit)
    ) {
      return ccFlag(code)
    }
  }

  for (const rule of CODE_RULES) if (rule.bare && rule.bare.test(text)) return ccFlag(rule.cc)
  for (const rule of CODE_RULES) if (rule.numbered.test(text)) return ccFlag(rule.cc)

  // 冷门地区：只认「大写代码 + 编号」（如 BZ01 / SC2），排除 CF/IO/SS 等英文/技术缩写撞码
  const uncommon = text.match(/\b([A-Z]{2})[-_ ]?\d{1,3}\b/g) || []
  for (const token of uncommon) {
    const code = token.slice(0, 2)
    if (!COUNTRY_CODES.has(code) || WORD_LIKE_CODES.has(code) || AMBIGUOUS_CODES.has(code)) continue
    if (REGION_MAP.some(entry => entry.cc === code || (entry.codes || []).includes(code))) continue
    return ccFlag(code)
  }

  // 兜底：小写短码只认「紧跟在中文后面的独立 token」（杭州电信 hk 家宽）或「域名标签」
  // （hk.example.com / us1.node.com）。不扫普通英文文本，否则 Casa de Campo 的 de、go to us 的 us 会误判
  const lowerTokens = []
  const cjkRe = /[\u3400-\u9fff]\s+([a-z]{2})\d{0,3}(?=$|[^a-zA-Z])/g
  for (let m; (m = cjkRe.exec(text)); ) lowerTokens.push(m[1])
  // 域名标签分支只对「完整域名形状」生效（含点、无空格），否则 de la Cruz 开头的 de 会成德国
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(text.trim())) {
    lowerTokens.push(...(text.match(/(?:^|\.)([a-z]{2})\d{0,3}(?=$|[^a-zA-Z])/g) || []))
  }
  for (const token of lowerTokens) {
    const code = token.replace(/[^a-z]/g, '').slice(0, 2).toUpperCase()
    if (!COUNTRY_CODES.has(code) || WORD_LIKE_CODES.has(code) || AMBIGUOUS_CODES.has(code)) continue
    return ccFlag(code)
  }
  if (emojiFallback) {
    const matched = text.match(FLAG_EMOJI_RE)
    if (matched) return matched[0]
  }
  // CN 关键词最后兜底（「大陆」「内地」「中国(不含港澳台)」）
  const cn = REGION_MAP.find(entry => entry.cc === 'CN')
  if (cn && cn.re.test(text)) return ccFlag(cn.cc)
  return ''
}

function regionCode(flag) {
  if (!flag) return ''
  const cc = Array.from(flag).map(char => String.fromCharCode(char.codePointAt(0) - 0x1F1E6 + 65)).join('')
  return cc === 'GB' ? 'UK' : cc
}

function originalMarkers(name, base, separator, flag) {
  const escape = escapeRe
  const numeric = '\\d+(?:\\.\\d+)?'

  // 1) 与新 base 完全一致的历史输出（含编号 / 🏠 / 倍率）
  const previous = name.match(new RegExp(`^${escape(base)}(?:${escape(separator)}\\d+)? ((?:🏠|[Hh])(?: ${numeric})?|${numeric})$`, 'i'))
  if (previous) {
    return previous[1].replace(/^[hH]/, '🏠')
  }

  // 2) 入口城市/地区变了：旧名字结尾仍是「地区代码 + 编号 + 🏠 + 倍率」，
  //    不依赖新 base，据此保留家宽与倍率（尾码必须与本次识别出的落地码一致）
  const tail = parseGeneratedTail(name, flag, separator)
  if (tail) return [tail.home ? '🏠' : '', tail.multiplier].filter(Boolean).join(' ')

  const home = HOME_RE.test(name) || name.includes('🏠')
  const multiplier = extractMultiplier(name)

  return [home ? '🏠' : '', multiplier].filter(Boolean).join(' ')
}

// 解析本脚本生成名称的结尾「<CODE> [编号] [🏠|H] [倍率]」，返回 { home, multiplier }。
// 只认尾码与本次落地码一致的写法，避免把无关原名里的尾数/小数当成倍率。
function parseGeneratedTail(name, flag, separator = ' ') {
  const text = String(name || '')
  const expected = String(flag || '').toUpperCase()
  if (!expected) return null
  const want = expected === 'UK' ? 'GB' : expected
  const index = `(?:${escapeRe(separator)}\\d{1,3})?`
  const matchTail = pattern => {
    const found = text.match(new RegExp(`(?:^| )([A-Za-z]{2})${index} ${pattern}$`))
    if (!found) return null
    const code = found[1].toUpperCase()
    return (code === 'UK' ? 'GB' : code) === want ? found : null
  }
  // 带 🏠：倍率可有可无（整数或小数）
  const withHome = matchTail('(?:🏠|[Hh])(?: (\\d+(?:\\.\\d+)?))?')
  if (withHome) return { home: true, multiplier: withHome[2] || '' }
  // 不带 🏠：小数倍率（HK 0.2 / HK 1 0.5）或「编号 + 整数倍率」（JP 1 2），
  // 已生成格式里尾数本身就是标记，保留不会错（单编号时与原名等价）
  const decimal = matchTail('(\\d+\\.\\d+)')
  if (decimal) return { home: false, multiplier: decimal[2] }
  const integer = matchTail('(\\d{1,3})')
  if (integer) return { home: false, multiplier: integer[2] }
  return null
}

// 从原节点名里提取倍率数字（完整保留小数位）。顺序从明确到模糊，避免错取带宽/编号。
function extractMultiplier(name) {
  const text = String(name || '')
  const patterns = [
    // 倍率: 1.5 / 倍率：0.2倍
    /倍率\s*[:：=]?\s*(\d+(?:\.\d+)?)(?![.\d])/,
    // 0.5倍 / 2x / 1.0X
    /(?:^|[^0-9A-Za-z.])(\d+(?:\.\d+)?)\s*(?:倍|[xX×])(?![0-9A-Za-z.])/,
    // ×0.5 / x2
    /(?:^|[^0-9A-Za-z.])[xX×]\s*(\d+(?:\.\d+)?)(?![0-9A-Za-z.])/,
    // 本脚本自己的输出格式「🏠 0.5」「H 0.5」：没有“倍/x”后缀时也能还原，避免更新丢倍率
    /(?:🏠|(?:^|\s)[Hh])\s*(\d+(?:\.\d+)?)(?![0-9A-Za-z.])/,
    // 家宽标记后直接跟的小数（家宽 0.5）：明确属于家宽倍率，不是无关尾数
    /(?:家宽|家寬|家庭宽带|家庭寬帶)\s*(\d+\.\d+)(?![0-9A-Za-z.])/,
  ]
  for (const pattern of patterns) {
    const matched = text.match(pattern)
    if (matched) return matched[1]
  }
  return ''
}

function numberDuplicates(proxies, separator, nameParts = new Map()) {
  const counts = new Map()
  for (const proxy of proxies) {
    if (!proxy || !proxy.name) continue
    const name = String(proxy.name)
    counts.set(name, (counts.get(name) || 0) + 1)
  }

  // 严密占位：将所有现有节点名称均记为已占用
  const taken = new Set()
  for (const proxy of proxies) {
    if (proxy && proxy.name) taken.add(String(proxy.name))
  }

  const cursor = new Map()
  for (const proxy of proxies) {
    if (!proxy || !proxy.name) continue
    const parts = nameParts.get(proxy)
    // 只对本次脚本改名的节点编号，未改名（信息/保留原名）节点不动
    if (!parts) continue
    const base = String(proxy.name)
    if ((counts.get(base) || 0) < 2) continue
    let index = cursor.get(base) || 0
    let candidate
    do {
      index += 1
      candidate = parts && parts.suffix
        ? `${parts.base}${separator}${index} ${parts.suffix}`
        : `${base}${separator}${index}`
    } while (taken.has(candidate))
    cursor.set(base, index)
    taken.add(candidate)
    proxy.name = candidate
  }
}

// ==========================================
// 5. 基础通用工具函数
// ==========================================
function cleanServer(target) {
  let str = String(target || '').trim()
  str = str.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '')
  str = str.split('/')[0].split('?')[0]
  const ipv6Bracket = str.match(/^\[([0-9a-fA-F:.]+)\](?::\d+)?$/)
  if (ipv6Bracket) return ipv6Bracket[1]
  if ((str.match(/:/g) || []).length > 1) return str
  return str.replace(/:\d+$/, '')
}

// ==========================================
// 缓存聚合写入
// ------------------------------------------
// scriptResourceCache 只能按单 key set，逐条 set 会写放大（尤其每轮几百个 body/DNS）。
// 这里把本轮所有变更先放内存，结束时汇总成一条 journal 记录写一次；
// 读取顺序：本轮内存 -> journal 记录 -> 旧版按 key 单独写入的缓存（保持兼容）。
// ==========================================
const CACHE_JOURNAL_KEY = 'isp-flag:v4:journal'
const CACHE_MAX_ENTRIES = 3000

function createCacheStore(cache, enabled) {
  const pending = new Map()
  let journal = null
  let loaded = false

  const load = () => {
    if (loaded) return journal
    loaded = true
    let raw
    try {
      raw = cache.get(CACHE_JOURNAL_KEY)
    } catch (_) {
      raw = null
    }
    journal = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    return journal
  }

  return {
    enabled,
    get(key) {
      if (!enabled) return undefined
      const now = Date.now()
      const queued = pending.get(key)
      if (queued && queued.exp > now) return queued.value
      const stored = load()[key]
      if (stored && typeof stored === 'object' && Number(stored.exp) > now) return stored.value
      // 兼容旧版本逐 key 写入的缓存
      let legacy
      try {
        legacy = cache.get(key)
      } catch (_) {
        legacy = undefined
      }
      return legacy === undefined || legacy === null ? undefined : legacy
    },
    set(key, value, ttl) {
      if (!enabled) return
      pending.set(key, { value, exp: Date.now() + Math.max(1000, Number(ttl) || 0) })
    },
    flush() {
      if (!enabled || !pending.size) return
      const now = Date.now()
      const merged = { ...load() }
      let maxTtl = 0
      for (const [key, item] of pending) {
        merged[key] = item
        maxTtl = Math.max(maxTtl, item.exp - now)
      }
      pending.clear()
      for (const key of Object.keys(merged)) {
        const item = merged[key]
        if (!item || typeof item !== 'object' || !(Number(item.exp) > now)) delete merged[key]
      }
      const keys = Object.keys(merged)
      if (keys.length > CACHE_MAX_ENTRIES) {
        keys.sort((a, b) => merged[a].exp - merged[b].exp)
        for (const key of keys.slice(0, keys.length - CACHE_MAX_ENTRIES)) delete merged[key]
      }
      try {
        cache.set(CACHE_JOURNAL_KEY, merged, Math.max(maxTtl, 60000))
      } catch (_) {
        // 缓存不可写不影响本次改名结果
      }
    },
  }
}

function makeLimiter(perMinute, wait) {
  const stamps = []
  let penaltyUntil = 0
  return {
    async acquire() {
      for (;;) {
        const now = Date.now()
        if (penaltyUntil > now) {
          await wait(penaltyUntil - now)
          continue
        }
        while (stamps.length && now - stamps[0] >= 60000) stamps.shift()
        if (stamps.length < perMinute) {
          stamps.push(now)
          return
        }
        await wait(60000 - (now - stamps[0]) + 50)
      }
    },
    penalize(seconds) {
      penaltyUntil = Math.max(penaltyUntil, Date.now() + Math.max(1, seconds) * 1000)
    },
  }
}

function parseJson(res) {
  const raw = res?.body ?? res?.data ?? res
  if (raw && typeof raw === 'object') return raw
  try {
    return JSON.parse(String(raw || ''))
  } catch (_) {
    return null
  }
}

function encodeDnsQuery(domain) {
  const labels = String(domain || '').replace(/\.$/, '').split('.').filter(Boolean)
  const chunks = [Buffer.from([0x1a, 0x2b, 0x01, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])]
  for (const label of labels) {
    const bytes = Buffer.from(label, 'utf8')
    if (!bytes.length || bytes.length > 63) throw new Error('域名标签长度无效')
    chunks.push(Buffer.from([bytes.length]), bytes)
  }
  chunks.push(Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01]))
  return Buffer.concat(chunks)
}

function parseDnsARecords(input) {
  const msg = Buffer.isBuffer(input) ? input : Buffer.from(input || [])
  if (msg.length < 12) throw new Error('DNS 响应长度不足')
  const rcode = msg.readUInt16BE(2) & 0x000f
  if (rcode !== 0) throw new Error(`DNS 响应状态码 ${rcode}`)
  const qd = msg.readUInt16BE(4)
  const an = msg.readUInt16BE(6)
  let offset = 12
  const skipName = () => {
    let guard = 0
    while (offset < msg.length) {
      const len = msg[offset]
      if (len === 0) {
        offset += 1
        return
      }
      if ((len & 0xc0) === 0xc0) {
        offset += 2
        return
      }
      offset += len + 1
      if (++guard > 128) throw new Error('DNS 响应域名过长')
    }
    throw new Error('DNS 响应不完整')
  }
  for (let i = 0; i < qd; i++) {
    skipName()
    offset += 4
  }
  const ips = []
  for (let i = 0; i < an; i++) {
    skipName()
    if (offset + 10 > msg.length) throw new Error('DNS 响应不完整')
    const type = msg.readUInt16BE(offset)
    const klass = msg.readUInt16BE(offset + 2)
    const rdlen = msg.readUInt16BE(offset + 8)
    const start = offset + 10
    offset = start + rdlen
    if (offset > msg.length) throw new Error('DNS 响应不完整')
    if (type === 1 && klass === 1 && rdlen === 4) {
      const ip = `${msg[start]}.${msg[start + 1]}.${msg[start + 2]}.${msg[start + 3]}`
      if (isIPv4(ip)) ips.push(ip)
    }
  }
  return ips
}

function header(res, key) {
  const headers = res?.headers
  if (!headers || typeof headers !== 'object') return undefined
  for (const name of Object.keys(headers)) {
    if (name.toLowerCase() !== key) continue
    const value = headers[name]
    return Array.isArray(value) ? value[0] : value
  }
  return undefined
}

function chunk(list, size) {
  // 用入参数组的空切片初始化，保持与入参同一数组 realm（纯函数，不依赖外部构造器）
  const out = list.slice(0, 0)
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

function bool(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback
  return !/^(false|0|no|off|disabled)$/i.test(String(value).trim())
}

function int(value, fallback, min, max) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(parsed)))
}

function ccFlag(cc) {
  const code = String(cc || '').toUpperCase()
  if (!/^[A-Z]{2}$/.test(code)) return ''
  return String.fromCodePoint(...[...code].map(char => 0x1f1e6 + char.charCodeAt(0) - 65))
}

function isIPv4(value) {
  const str = String(value || '')
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(str)) return false
  return str.split('.').every(part => Number(part) <= 255 && (part === '0' || !/^0/.test(part)))
}

function isIPv6(value) {
  const str = String(value || '').replace(/^\[|\]$/g, '')
  if (!str.includes(':')) return false
  if (!/^[0-9a-fA-F:.]+$/.test(str)) return false
  if ((str.match(/::/g) || []).length > 1) return false
  const groups = str.split(':')
  if (groups.length > 8) return false
  return groups.every(group => group === '' || /^[0-9a-fA-F]{1,4}$/.test(group) || isIPv4(group))
}

function isIP(value) {
  return isIPv4(value) || isIPv6(value)
}

function compareIPv4(a, b) {
  const pa = String(a).split('.').map(Number)
  const pb = String(b).split('.').map(Number)
  for (let i = 0; i < 4; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i]
  }
  return 0
}

function hash(input) {
  let value = 5381
  const str = String(input)
  for (let i = 0; i < str.length; i++) value = ((value << 5) + value + str.charCodeAt(i)) | 0
  return (value >>> 0).toString(36)
}

function msg(error) {
  return error?.message || String(error)
}

function escapeRe(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
