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
  { cc: 'KR', re: /韩国|韓國|南韩|首尔|首爾|\bkorea\b|\bseoul\b|한국/i, bare: true },
  { cc: 'KP', re: /朝鲜|北韩|\bnorth[\s-]*korea\b/i },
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

const CODE_RULES = (() => {
  const out = []
  for (const entry of REGION_MAP) {
    for (const code of entry.codes || [entry.cc]) {
      if (WORD_LIKE_CODES.has(code)) continue
      out.push({
        cc: entry.cc,
        numbered: new RegExp(`\\b${code}[-_ ]?\\d{1,3}\\b`, 'i'),
        bare: entry.bare ? new RegExp(`\\b${code}\\b`) : null,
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
  [/\bamazon[\s-]*web[\s-]*services\b|\bamazon[\s-]*technologies\b|\bamazon\b|\baws\b/i, 'AWS'],
  [/\bmicrosoft[\s-]*azure\b|\bazure\b|\bmicrosoft\b/i, 'Azure'],
  [/\bgoogle[\s-]*fiber\b/i, 'Google Fiber'],
  [/\bgoogle[\s-]*cloud\b|\bgoogle\b/i, 'Google Cloud'],
  [/\boracle\b/i, 'Oracle Cloud'],
  [/阿里云|阿里巴巴|\balibaba\b|\baliyun\b|\balicloud\b/i, '阿里云'],
  // 彻底收口腾讯云及其常见历史机房 (如安慧桥/AS45090 等)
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
  [/\bleaseweb\b/i, 'Leaseweb'],
  [/\bupcloud\b/i, 'UpCloud'],
  [/\bscaleway\b/i, 'Scaleway'],
  [/\bibm\b|\bsoftlayer\b/i, 'IBM Cloud'],
  [/\bzenlayer\b/i, 'Zenlayer'],
  [/\bracknerd\b/i, 'RackNerd'],
  [/\bbuyvm\b|\bfrantech\b/i, 'BuyVM'],
  [/\bgreencloud\b/i, 'GreenCloud'],
  [/\bhosthatch\b/i, 'HostHatch'],
  [/\bkamatera\b/i, 'Kamatera'],
  [/\bnetcup\b/i, 'netcup'],
  [/\bm247[\s-]*europe\b/i, 'M247 Europe'],
  [/\bm247\b/i, 'M247'],
  [/搬瓦工|\bbandwagon\b|\bit7\b/i, 'BandwagonHost'],
  [/\bmisaka\b/i, 'Misaka'],
  [/\bhurricane[\s-]*electric\b|\bhe\.net\b/i, 'Hurricane Electric'],
  [/\bcogent\b/i, 'Cogent'],
  [/\btelia\b|\barelion\b/i, 'Telia'],
  [/\bgtt\b/i, 'GTT'],
  [/\bg-?core\b|\bgcorelabs\b/i, 'Gcore'],
  [/\bcloudflare\b/i, 'Cloudflare'],
  [/\bakamai\b/i, 'Akamai'],
  [/\bfastly\b/i, 'Fastly'],
  // 国内二线云 / IDC
  [/曙光|中科方德|\bsugon\b/i, '曙光云'],
  [/易现实|亿恩科技|\byien\b/i, '亿恩'],
  [/白丝云|\bbagevent\b/i, 'Bagevent'],
  [/UCloud.*海外|\buc[\s-]*global\b/i, 'UCloud海外'],
  [/光速云|\bguangsu\b/i, '光速云'],
  [/群晖|\bsynology\b/i, '群晖'],
  [/恒创科技|\bhenghost\b/i, '恒创科技'],
  [/微基智能|\bwiki[\s-]*intel\b/i, '微基智能'],
  [/UU云|\buucloud\b/i, 'UU云'],
  [/鹏博士电信通|\btongyong\b/i, '鹏博士'],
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
  [/江苏无锡IDC|\bwuxi\b/i, '无锡IDC'],
  [/北京卓望|\bzhuowang\b/i, '卓望'],
  [/云硕|\byunshuo\b/i, '云硕'],
  [/蓝队云|\blandui\b/i, '蓝队云'],
  [/云南蓝队|\byunnan\b/i, '蓝队云'],
  [/浩瀚云|\bhaohan\b/i, '浩瀚云'],
  [/共享云|\bgongxiang\b/i, '共享云'],
  // 国际主流 VPS / 云
  [/\bmegaport\b/i, 'Megaport'],
  [/\bequinix\b/i, 'Equinix'],
  [/\binterxion\b/i, 'Interxion'],
  [/\bglobal[\s-]*switch\b/i, 'Global Switch'],
  [/\btelehouse\b/i, 'Telehouse'],
  [/\bcore[\s-]*site\b|\bcoresite\b/i, 'CoreSite'],
  [/\bdigital[\s-]*realty\b/i, 'Digital Realty'],
  [/\bcyxtera\b/i, 'Cyxtera'],
  [/\bvantage\b/i, 'Vantage'],
  [/\bservercentral\b/i, 'ServerCentral'],
  [/\bdeft\b/i, 'Deft'],
  [/\bsmartsolutions\b|\bsmarttech\b/i, 'Smarttech'],
  [/\bcloudSigma\b/i, 'CloudSigma'],
  [/\bjoypixels\b/i, 'JoyPixels'],
  [/\bpackethub\b/i, 'PacketHub'],
  [/\bserverius\b/i, 'Serverius'],
  [/\btransip\b/i, 'TransIP'],
  [/\b ByteInternet\b/i, 'ByteInternet'],
  [/\bworldstream\b/i, 'WorldStream'],
  [/\bi3d\b/i, 'i3D'],
  [/\bprivex\b/i, 'Privex'],
  [/\bnforce\b/i, 'NForce'],
  [/\bflokiNET\b/i, 'FlokiNET'],
  [/\b1982hosting\b/i, '1982 Hosting'],
  [/\bsmart-host\b/i, 'SmartHost'],
  [/\bhostbrr\b/i, 'HostBrr'],
  [/\bmyhosti\b/i, 'Hosti'],
  [/\bdartnode\b/i, 'DartNode'],
  [/\baeza\b/i, 'Aeza'],
  [/\bvps\b(?=[\s-]*server\b)/i, 'VPS Server'],
  [/\bhostinger\b/i, 'Hostinger'],
  [/\bnamecheap\b/i, 'Namecheap'],
  [/\bgodaddy\b|\bgd[\s-]*hosts\b/i, 'GoDaddy'],
  [/\bhostwinds\b/i, 'HostWinds'],
  [/\bintersever\b/i, 'InterSever'],
  [/\binterserver\b/i, 'InterServer'],
  [/\bhostens\b/i, 'Hostens'],
  [/\bcloudcone\b/i, 'CloudCone'],
  [/\bspartanhost\b/i, 'Spartan Host'],
  [/\bhostodo\b/i, 'Hostodo'],
  [/\bfrantech\b/i, 'Frantech'],
  [/\bgullo\b/i, 'Gullo'],
  [/\bnativeplex\b/i, 'Nativeplex'],
  [/\bserver\.\?farm\b/i, 'Server Farm'],
  [/\bmemory\s?leak\b/i, 'Memory Leak'],
  [/\bhosteons\b/i, 'Hosteons'],
  [/\bsyspok\b/i, 'Syspok'],
  [/\bmedialocation\b/i, 'MediaLocation'],
  [/\bhostSlayer\b/i, 'HostSlaye'],
  [/\bevolvesi\b/i, 'Evolve'],
  [/\blitespeed\b/i, 'LiteSpeed'],
  [/\btactical\b/i, 'Tactical'],
  [/\bvir[$]mach\b/i, 'Virmach'],
  [/\bcloudpal\b/i, 'CloudPal'],
  [/\bmegalayer\b/i, 'Megalayer'],
  [/\bstarrydns\b/i, 'StarryDNS'],
  [/\bsharktech\b/i, 'Sharktech'],
  [/\bnpacket\b/i, 'Npacket'],
  [/\bfly[\s-]*tech\b/i, 'FlyTech'],
  [/\bhkbn\b/i, 'HKBN'],
  [/\bhkt\b/i, 'HKT'],
  [/\bhutchison\b|\b3[\s-]*hk\b/i, '和记电讯'],
  [/\bsmartone\b|\bsmsc\b/i, 'SmarTone'],
  [/\bforfone\b/i, 'FORFONE'],
  [/\bbuyvm\s?vegas\b/i, 'BuyVM'],
  [/\bmeaculpa\b/i, 'MeaCulpa'],
  [/\brackcentral\b/i, 'RackCentral'],
  [/\bracksnail\b/i, 'RackSnail'],
  [/\bawsxen\b/i, 'AWS Xen'],
  [/\bmicro([\s-]*)?cloud\b/i, 'MicroCloud'],
  [/\bservarica\b/i, 'Servarica'],
  [/\bcloudie\b/i, 'Cloudie'],
  [/\bxocean\b/i, 'Xocean'],
  [/\bhax\.co\b/i, 'HAX'],
  [/\bwoiden\b/i, 'Woiden'],
  [/\btizix\b/i, 'Tizix'],
  [/\bnovog\b/i, 'NovoServe'],
  [/\bnovoserve\b/i, 'NovoServe'],
  [/\bhostslim\b/i, 'HostSlim'],
  [/\bsysctl\b/i, 'Sysctl'],
  [/\bmivps\b/i, 'MIVPS'],
  [/\binvservers\b/i, 'INVServer'],
  [/\bvpshosting\b/i, 'VPSHosting'],
  [/\bipv6\.net\b/i, 'IPv6.net'],
  [/\bda[\s-]*it\b/i, 'DA IT'],
  [/\bhon\.?co\b/i, 'HonCo'],
  [/\bworldcloud\b/i, 'WorldCloud'],
  [/\bsmartly\b/i, 'Smartly'],
  [/\balpha[\s-]*vps\b/i, 'AlphaVPS'],
  [/\bhostens?\b/i, 'Hostens'],
  [/\btimeweb\b/i, 'Timeweb'],
  [/\bruvds\b/i, 'RUVDS'],
  [/\bselectel\b/i, 'Selectel'],
  [/\bds[\s-]*host\b/i, 'DS Host'],
  [/\bvdsina\b/i, 'VDSina'],
  [/\bfirstvds\b/i, 'FirstVDS'],
  [/\breg\.?ru\b/i, 'REG.RU'],
  [/\bspaceweb\b/i, 'SpaceWeb'],
  [/\bcloudvps\b/i, 'CloudVPS'],
  [/\bitl[\s-]*dog\b/i, 'ITLDC'],
  [/\bserverius\b/i, 'Serverius'],
  [/\bserverius\b/i, 'Serverius'],
  [/\bchosencdn\b/i, 'ChosenCDN'],
  [/\b3x-?data\b/i, '3X Data'],
  [/\bvt[a]?r\b/i, 'VTR'],
  [/\bui?ps\b/i, 'UIPS'],
  [/\bflysec\b/i, 'FlySec'],
  [/\bceoge?\b/i, 'Ceog'],
  [/\bworld4you\b/i, 'World4You'],
  [/\baxelaris\b/i, 'Axelaris'],
  [/\bipspace\b/i, 'IPSpace'],
  [/\bllama\.?id\b/i, 'LlamaID'],
  [/\bpath\.?net\b/i, 'Path.net'],
  [/\binterlir\b/i, 'InterLIR'],
  [/\bipv4\.?gg\b/i, 'IPv4.gg'],
  [/\bhostvillage\b/i, 'HostVillage'],
  [/\bcachefly\b/i, 'CacheFly'],
  [/\bcdn77\b/i, 'CDN77'],
  [/\bkeycdn\b/i, 'KeyCDN'],
  [/\bsection\.?io\b/i, 'Section.io'],
  [/\bcdn[\s-]*networks\b/i, 'CDN Networks'],
  [/\breblacks\b/i, 'Reblacks'],
  [/\bquantil\b/i, 'Quantil'],
  [/\bverizondigital\b/i, 'Edgecast'],
  [/\bstackpath\b/i, 'StackPath'],
  [/\bmaxcdn\b/i, 'MaxCDN'],
  [/\bhighwinds\b/i, 'Highwinds'],
  [/\blimelight\b/i, 'Limelight'],
  [/\brev\.?cast\b/i, 'Revc'],
  [/\bcdn77\b/i, 'CDN77'],
  [/\bprefer\.?to\b/i, 'PreferTo'],
  [/\bcloudfloor\b/i, 'Cloudfloor'],
  [/\bpeering\.?db\b/i, 'PeeringDB'],
  [/\btebex\b/i, 'Tebex'],
  [/\bmyloc\b/i, 'myLoc'],
  [/\bfirst\-?root\b/i, 'First Root'],
  [/\bhosteurope\b/i, 'Host Europe'],
  [/\bplusserver\b/i, 'PlusServer'],
  [/\bmanitu\b/i, 'Manitu'],
  [/\bdomaingo\b/i, 'DomainGo'],
  [/\bflynn\b/i, 'Flynn'],
  [/\bdogado\b/i, 'dogado'],
  [/\bnetcup\.?de\b/i, 'netcup'],
  [/\bwebgo\b/i, 'WebGo'],
  [/\blima-?labs\b/i, 'Lima Labs'],
  [/\bvar\-?host\b/i, 'VarHost'],
  [/\bspinach\.?host\b/i, 'Spinach Host'],
  [/\bhostUnusual\b/i, 'HostUnusual'],
  [/\bsmarthost\b/i, 'SmartHost'],
  [/\bhosting\.?uk\b/i, 'Hosting UK'],
  [/\bkrystal\b/i, 'Krystal'],
  [/\b20i\b/i, '20i'],
  [/\bmythic[\s-]*beasts\b/i, 'Mythic Beasts'],
  [/\bbytemark\b/i, 'Bytemark'],
  [/\bmicro\.?cloud\b/i, 'MicroCloud'],
  [/\bclouvids\b/i, 'Clouvids'],
  [/\bionos\b|\b1&1\b/i, 'IONOS'],
  [/\bhostpoint\b/i, 'Hostpoint'],
  [/\binfomaniak\b/i, 'Infomaniak'],
  [/\bprivate[\s-]*layer\b/i, 'Private Layer'],
  [/\bnutanix\b/i, 'Nutanix'],
  [/\bopenstack\b/i, 'OpenStack'],
  [/\bonapp\b/i, 'OnApp'],
  [/\bsolusvm\b/i, 'SolusVM'],
  [/\bvirtualizor\b/i, 'Virtualizor'],
  [/\bproxmox\b/i, 'Proxmox'],
  [/\bvmware\b/i, 'VMware'],
  [/\bxen\b(?![\s-]*project\b)/i, 'Xen'],
  [/\bkubernetes?\b/i, 'Kubernetes'],
  [/\bdocker\b/i, 'Docker'],
  [/\bpurplefox\b/i, 'PurpleFox'],
  [/\bdark\.?host\b/i, 'DarkHost'],
  [/\bflydata\b/i, 'FlyData'],
  [/\bnovogara\b/i, 'NovoGara'],
  [/\bhostiai\b/i, 'Hostiai'],
  [/\bvpsserver\.?com\b/i, 'VPSServer'],
  [/\bverpex\b/i, 'Verpex'],
  [/\bhostarmada\b/i, 'HostArmada'],
  [/\bgreengeeks\b/i, 'GreenGeeks'],
  [/\ba2[\s-]*hosting\b/i, 'A2 Hosting'],
  [/\bsiteground\b/i, 'SiteGround'],
  [/\bdreamhost\b/i, 'DreamHost'],
  [/\bhostgator\b/i, 'HostGator'],
  [/\bbluehost\b/i, 'Bluehost'],
  [/\bipage\b/i, 'iPage'],
  [/\bfatcow\b/i, 'FatCow'],
  [/\bhostmetro\b/i, 'HostMetro'],
  [/\binmotion\b/i, 'InMotion'],
  [/\bweb\.?com\b/i, 'Web.com'],
  [/\behost\b/i, 'eHost'],
  [/\bscalahosting\b/i, 'ScalaHosting'],
  [/\bchemicloud\b/i, 'ChemiCloud'],
  [/\bhostpony\b/i, 'HostPony'],
  [/\btempest[\s-]*hosting\b/i, 'Tempest Hosting'],
  [/\bfrostbyte\b/i, 'Frostbyte'],
  [/\bxd4rker\b/i, 'Xd4rker'],
  [/\bslice\.?io\b/i, 'Slice.io'],
  [/\bmelbikomas\b/i, 'Melbikomas'],
  [/\bzeither\b/i, 'Zeither'],
  [/\bpq\.?hosting\b/i, 'PQ Hosting'],
  [/\bhost\.?up\.?tor\b/i, 'HostUpTor'],
  [/\baeza\b/i, 'Aeza'],
  [/\bhostbree\b/i, 'HostBree'],
  [/\bsmartpick\b/i, 'SmartPick'],
  [/\bvpsmansion\b/i, 'VPSMansion'],
  [/\bminecraft\.?host\b/i, 'Minecraft Host'],
  [/\bshock\.?byte\b/i, 'Shockbyte'],
  [/\bpebblehost\b/i, 'PebbleHost'],
  [/\bnodecraft\b/i, 'Nodecraft'],
  [/\bplox\.?host\b/i, 'PloxHost'],
  [/\bemrys\b/i, 'Emrys'],
  [/\bkinetic\b/i, 'Kinetic'],
  [/\bisgenius\b/i, 'IsGenius'],
  [/\bscan\.?host\b/i, 'ScanHost'],
  [/\bnova\.?cloud\b/i, 'NovaCloud'],
  [/\bsydney\.?cloud\b/i, 'SydneyCloud'],
  [/\bmicrohost\b/i, 'MicroHost'],
  [/\bvps.?city\b/i, 'VPS.City'],
  [/\bhostodo\b/i, 'Hostodo'],
  [/\bspartan[\s-]*host\b/i, 'Spartan Host'],
  [/\brackwares?\b/i, 'RackWare'],
  [/\bmerit\.?network\b/i, 'Merit Network'],
  [/\bwownet\b/i, 'Wownet'],
  [/\bdatalayer\b/i, 'Datalayer'],
  [/\bservperso\b/i, 'ServPerso'],
  [/\bhostbrr\b/i, 'HostBrr'],
  [/\balpha[al-]*group\b/i, 'AlphaGroup'],
  [/\bcloudie\b/i, 'Cloudie'],
  [/\bsnow\.?vps\b/i, 'SnowVPS'],
  [/\binazuma\b/i, 'Inazuma'],
  [/\bvalor\.?host\b/i, 'ValorHost'],
  [/\bsan?car\b/i, 'Sancar'],
  [/\bgcore.?\w*\b/i, 'Gcore'],
  [/\bwx\.?no\.?c\b/i, 'WxNoC'],
  [/\btata[\s-]*communications\b|\btata\b/i, 'Tata'],
  [/\bpair\.?net\b/i, 'Pair Networks'],
  [/\biana\b/i, 'IANA'],
  [/\btoplayer\b/i, 'TopLayer'],
  [/\bglobalfrag\b/i, 'GlobalFrag'],
  [/\bfragsys\b/i, 'FragSys'],
  [/\bspeed\.?wire\b/i, 'SpeedWwire'],
  [/\bspeedwire\b/i, 'SpeedWire'],
  [/\bdj\.?retards\b/i, 'DJ Retards'],
  [/\bzomro\b/i, 'Zomro'],
  [/\bjava\.?host\b/i, 'JavaHost'],
  [/\bmircart\b/i, 'Mircart'],
  [/\bmircarta\b/i, 'Mircarta'],
  [/\btech\_?\w*\b/i, 'TechHost'],
  [/\bsy\.?data\.?id\b/i, 'SY Data'],
  [/\bhofstadter\b/i, 'Hofstadter'],
  [/\bgrid.?\w*\b/i, 'Grid'],
  [/\bsnow\.?tom\.?bid\b/i, 'SnowTomBid'],
  [/\boper\.?cdn\b/i, 'OperCDN'],
  [/\bcloudflare[\s-]*warp\b/i, 'Cloudflare WARP'],
  [/\bdeskly\b/i, 'Deskly'],
  [/\bhostslim\b/i, 'HostSlim'],
  [/\bvpsserver\b/i, 'VPSServer'],
  [/\beverhost\b/i, 'EverHost'],
  [/\bjournalistic\b/i, 'Journalistic'],
  [/\bvds\.?sh\b/i, 'VDS.sh'],
  [/\baws\.?direct\b/i, 'AWS Direct'],
  [/\bterra[\s-]*host\b/i, 'TerraHost'],
  [/\bcinfu\b/i, 'CINFU'],
  [/\bcontabo\.?de\b/i, 'Contabo'],
  [/\bcontabo\.?com\b/i, 'Contabo'],
  [/\bdsrv\.?in\b/i, 'DSRV'],
  [/\bpurple\.?cloud\b/i, 'PurpleCloud'],
  [/\bhostvulse\b/i, 'HostVulse'],
  [/\bxhost\.?group\b/i, 'XHostGroup'],
  [/\bRatPro\b/i, 'RatPro'],
  [/\btrust.?\w*\b/i, 'TrustHost'],
  [/\bnovog\.?net\b/i, 'NovoG'],
  [/\bhh\.?host\b/i, 'HH Host'],
  [/\bhostnubs\b/i, 'HostNubs'],
  [/\bmaxkupon\b/i, 'MaxKupon'],
  [/\bshallow\.?vps\b/i, 'ShallowVPS'],
  [/\bmelon.?\w*\b/i, 'MelonCloud'],
  [/\bionos\.?cloud\b/i, 'IONOS Cloud'],
  [/\bhostkey\b/i, 'Hostkey'],
  [/\bextra[\s-]*vm\b/i, 'ExtraVM'],
  [/\bx4b\.net\b/i, 'X4B'],
  [/\bipv6\.?lan\b/i, 'IPv6 LAN'],
  [/\bvpsbg\b/i, 'VPSBG'],
  [/\bbalticserver\b/i, 'Baltic Servers'],
  [/\bzomro\.?com\b/i, 'Zomro'],
  [/\bflokinet\b/i, 'FlokiNET'],
  [/\bhostvenom\b/i, 'HostVenom'],
  [/\blightnode\b/i, 'LightNode'],
  [/\bdo\.?host\b/i, 'DoHost'],
  [/\bcyan\.?node\b/i, 'CyanNode'],
  [/\bbluevps\b/i, 'BlueVPS'],
  [/\bmacloud\b/i, 'MA Cloud'],
  [/\bcloudzi\b/i, 'CloudZi'],
  [/\bhostens\.?com\b/i, 'Hostens'],
  [/\bipserver\b/i, 'IPServer'],
  [/\bnoc\.?org\b/i, 'NOC.org'],
  [/\bclickcloud\b/i, 'ClickCloud'],
  [/\bhyperfilter\b/i, 'HyperFilter'],
  [/\bshockvps\b/i, 'ShockVPS'],
  [/\bfly[\s-]*host\b/i, 'FlyHost'],
  [/\bnovixel\b/i, 'Novixel'],
  [/\bzenex\b/i, 'Zenex'],
  [/\bvpsag\b/i, 'VPSAG'],
  [/\bntt\.?com\b/i, 'NTT'],
  [/\bgnux\.?cn\b/i, 'GNUX'],
  [/\bgetarla\b/i, 'Getarla'],
  [/\bhax\.?co\b/i, 'HAX'],
  [/\bwoiden\.?com\b/i, 'Woiden'],
  [/\bsmartvalue\b/i, 'SmartValue'],
  [/\bhostslayer\b/i, 'HostSlaye'],
  [/\bkata[\s-]*cloud\b/i, 'KataCloud'],
  [/\bflytech\.?world\b/i, 'FlyTech'],
  [/\bfly[\s-]*tech\.?world\b/i, 'FlyTech'],
  [/\bhostule\b/i, 'Hostule'],
  [/\bhost-?eons\b/i, 'Hosteons'],
  [/\bhosteons\.?com\b/i, 'Hosteons'],
  [/\bcloud\.?idc\.?flex\b/i, 'CloudIDC'],
  [/\bhostb\.?in\b/i, 'HostB'],
  [/\bsam[\s-]*williams\b/i, 'Sam Williams'],
  [/\bnovixel\.?com\b/i, 'Novixel'],
  [/\bpurplefox\.?org\b/i, 'PurpleFox'],
  [/\bmc\.?host\b/i, 'MCHost'],
  [/\bworldstream\.?nl\b/i, 'WorldStream'],
  [/\bnforce\.?com\b/i, 'NForce'],
  [/\bserverius\.?net\b/i, 'Serverius'],
  [/\btransip\.?nl\b/i, 'TransIP'],
  [/\bm247\.?com\b/i, 'M247'],
  [/\bm247\.?eu\b/i, 'M247'],
  [/\bpath\.?net\b/i, 'Path.net'],
  [/\bhostslim\.?com\b/i, 'HostSlim'],
  [/\btechland\b/i, 'TechLand'],
  [/\bclouvider\b/i, 'Clouvider'],
  [/\bfnf\.?uk\b/i, 'FnF UK'],
  [/\bvelia\.?net\b/i, 'Velia'],
  [/\bvelianet\b/i, 'Velia'],
  [/\bchoopa\.?com\b/i, 'Choopa'],
  [/\bvultr[\s-]*holdings\b/i, 'Vultr'],
  [/\bconstant\.?com\b/i, 'Constant'],
  [/\bsyosetu\b/i, 'Syosetu'],
  [/\bproofplay\b/i, 'ProofPlay'],
  [/\bhostinc\.?nl\b/i, 'HostInc'],
  [/\bworld4you\.?at\b/i, 'World4You'],
  [/\baxelaris\.?com\b/i, 'Axelaris'],
  [/\bmegaport\.?com\b/i, 'Megaport'],
  [/\bix\.?lu\b/i, 'IX-LU'],
  [/\bluxvps\b/i, 'LuxVPS'],
  [/\bfr\.?net\b/i, 'FR.net'],
  [/\bscaleway\.?com\b/i, 'Scaleway'],
  [/\bonline\.?net\b/i, 'Online.net'],
  [/\bscale\.?dyn\.?com\b/i, 'Scaleway'],
  [/\bdedibox\b/i, 'Dedibox'],
  [/\bproxgroup\b/i, 'Proxgroup'],
  [/\bhost\.?vps\.?fr\b/i, 'HostVPS FR'],
  [/\bservperso\.?com\b/i, 'ServPerso'],
  [/\bkimsufi\b/i, 'Kimsufi'],
  [/\bsoyoustart\b/i, 'So you Start'],
  [/\bovh[\s-]*cloud\b/i, 'OVHcloud'],
  [/\brunabove\b/i, 'RunAbove'],
  [/\bgravelines\b/i, 'OVH Gravelines'],
  [/\bnumlog\b/i, 'Numlog'],
  [/\bgandi\b/i, 'Gandi'],
  [/\bonline\.?fr\b/i, 'Online.fr'],
  [/\bpulseheberg\b/i, 'PulseHeberg'],
  [/\bfirstheberg\b/i, 'FirstHeberg'],
  [/\bdamour\.?io\b/i, 'Damour.io'],
  [/\bex2\.?com\b/i, 'EX2'],
  [/\bplanethoster\b/i, 'PlanetHoster'],
  [/\bpanelbox\b/i, 'Panelbox'],
  [/\bcanadianwebhosting\b/i, 'Canadian Web Hosting'],
  [/\bwhc\.?ca\b/i, 'WHC'],
  [/\bcloudatcost\b/i, 'CloudatCost'],
  [/\bbunny\.?net\b/i, 'BunnyCDN'],
  [/\btribal[\s-]*football\b/i, 'Tribal Football'],
  [/\bhetzner\.?de\b/i, 'Hetzner'],
  [/\bhetzner\.?com\b/i, 'Hetzner'],
  [/\brobot\.?hetzner\b/i, 'Hetzner'],
  [/\bstrato\b/i, 'Strato'],
  [/\bnetcup\.?com\b/i, 'netcup'],
  [/\bhosteurope\.?de\b/i, 'Host Europe'],
  [/\bdogado\.?de\b/i, 'dogado'],
  [/\bmyloc\.?de\b/i, 'myLoc'],
  [/\bdatalix\b/i, 'Datalix'],
  [/\bspeedwire\.?de\b/i, 'SpeedWire'],
  [/\beez?\b(?=\.)/i, 'EE'],
  [/\bserverflex\b/i, 'ServerFlex'],
  [/\bnetfoundry\b/i, 'NetFoundry'],
  [/\buxuy\b/i, 'UXUY'],
  [/\bhostbrr\.?com\b/i, 'HostBrr'],
  [/\bcontabo\.?us\b/i, 'Contabo'],
  [/\bperformive\b/i, 'Perforative'],
  [/\bperformive\.?com\b/i, 'Performive'],
  [/\bzenlayer\.?com\b/i, 'Zenlayer'],
  [/\bpebblehost\.?com\b/i, 'PebbleHost'],
  [/\bcloudfanatic\b/i, 'CloudFanatic'],
  [/\bdartnode\.?com\b/i, 'DartNode'],
  [/\bmochi\.?host\b/i, 'MochiHost'],
  [/\baeza\.?io\b/i, 'Aeza'],
  [/\bhostbree\.?com\b/i, 'HostBree'],
  [/\bracknerd\.?com\b/i, 'RackNerd'],
  [/\bhostodo\.?com\b/i, 'Hostodo'],
  [/\bintersever\.?com\b/i, 'InterServer'],
  [/\binterserver\.?net\b/i, 'InterServer'],
  [/\bhostwindsn?\b/i, 'HostWinds'],
  [/\bcloudcone\.?com\b/i, 'CloudCone'],
  [/\bmegaprovider\b/i, 'MegaProvider'],
  [/\bhostplay\b/i, 'HostPlay'],
  [/\bhostplay\.?com\b/i, 'HostPlay'],
  [/\bmivps\.?org\b/i, 'MIVPS'],
  [/\bserverica\b/i, 'Serverica'],
  [/\bvevida\b/i, 'Vevida'],
  [/\bcloud\.?fi\b/i, 'Cloud.fi'],
  [/\bhetzner\.?fi\b/i, 'Hetzner'],
  [/\bupcloud\.?com\b/i, 'UpCloud'],
  [/\bupcloud\.?fi\b/i, 'UpCloud'],
  [/\bhostkey\.?ru\b/i, 'Hostkey'],
  [/\bruvds\.?com\b/i, 'RUVDS'],
  [/\btimeweb\.?com\b/i, 'Timeweb'],
  [/\btimeweb\.?cloud\b/i, 'Timeweb'],
  [/\bselectel\.?ru\b/i, 'Selectel'],
  [/\bvdsina\.?com\b/i, 'VDSina'],
  [/\bfirstvds\.?ru\b/i, 'FirstVDS'],
  [/\bregru\.?ru\b/i, 'REG.RU'],
  [/\bmasterhost\b/i, 'Masterhost'],
  [/\bhotblocks\b/i, 'HotBlocks'],
  [/\bqe\.?cloud\b/i, 'QE Cloud'],
  [/\bhost-?slim\b/i, 'HostSlim'],
  [/\bgrid\.?services\b/i, 'Grid Services'],
  [/\bgrid\.?cloud\b/i, 'Grid Cloud'],
  [/\bmelbikomas\.?eu\b/i, 'Melbikomas'],
  [/\bzomro\.?net\b/i, 'Zomro'],
  [/\bbalticserver\.?eu\b/i, 'Baltic Servers'],
  [/\bvpsbg\.?eu\b/i, 'VPSBG'],
  [/\bbt\.?hu\b/i, 'BT Hungary'],
  [/\bmaghreb\.?cc\b/i, 'MaghrebCC'],
  [/\bservarica\.?com\b/i, 'Servarica'],
  [/\bno\.?host\b/i, 'NO Host'],
  [/\bnetz\.?tion\b/i, 'NetzTion'],
  [/\bcloudsilicon\b/i, 'CloudSilicon'],
  [/\bathens?\.?dc\b/i, 'Athens DC'],
  [/\bhostdare\b/i, 'HostDare'],
  [/\bthe\.?storages\b/i, 'TheStorages'],
  [/\brackdog\b/i, 'RackDog'],
  [/\bsmartpick\.?net\b/i, 'SmartPick'],
  [/\bhi[\s-]*velocity\b/i, 'HiVelocity'],
  [/\bwebair\b/i, 'Webair'],
  [/\bcolocrossing\b/i, 'ColoCrossing'],
  [/\bbuyshared\b/i, 'BuyShared'],
  [/\bcoloc[\s-]*america\b/i, 'ColoAmerica'],
  [/\b123systems\b/i, '123systems'],
  [/\bhosthatch\.?com\b/i, 'HostHatch'],
  [/\bfrantech\.?ca\b/i, 'Frantech'],
  [/\bbuyvm\.?net\b/i, 'BuyVM'],
  [/\bramnode\b/i, 'Ramnode'],
  [/\bhostodo\b/i, 'Hostodo'],
  [/\bflare\.?host\b/i, 'FlareHost'],
  [/\bthrust\.?vps\b/i, 'ThrustVPS'],
  [/\bnerdbytes\b/i, 'NerdBytes'],
  [/\bwiredtree\b/i, 'WiredTree'],
  [/\blinuxtech\b/i, 'LinuxTech'],
  [/\bmaple[\s-]*hosting\b/i, 'Maple Hosting'],
  [/\bcloudvantage\b/i, 'CloudVantage'],
  [/\bprivate\.?one\b/i, 'PrivateONE'],
  [/\btor\.?cloud\b/i, 'TorCloud'],
  [/\bcologuard\b/i, 'Cologuard'],
  [/\bhostmist\b/i, 'HostMist'],
  [/\bsmart[al-]*server\b/i, 'SmartServer'],
  [/\bsmartserver\.?ca\b/i, 'SmartServer'],
  [/\bping?\s?host\b/i, 'PingHost'],
  [/\bwaat\.?eu\b/i, 'Waat'],
  [/\bnjalla\b/i, 'Njalla'],
  [/\b1982[\s-]*hosting\b/i, '1982 Hosting'],
  [/\bprgmr\b/i, 'Prgmr'],
  [/\bhostmist\.?com\b/i, 'HostMist'],
  [/\blinux\.?host\b/i, 'Linux Host'],
  [/\bhex\.?tier\b/i, 'HexTier'],
  [/\bsmartpick\.?io\b/i, 'SmartPick'],
  [/\bvpshosting\.?pl\b/i, 'VPSHosting'],
  [/\bhostow\.?pl\b/i, 'HostOW'],
  [/\bstat\.?pl\b/i, 'Stat.pl'],
  [/\bhostow\.?pl\b/i, 'HostOW'],
  [/\bmikrus\b/i, 'Mikr.us'],
  [/\bnetart\b/i, 'Netart'],
  [/\bnazwa\.?pl\b/i, 'Nazwa.pl'],
  [/\bhome\.?pl\b/i, 'Home.pl'],
  [/\bcali\.?net\b/i, 'Cali.net'],
  [/\bhosterbox\b/i, 'Hosterbox'],
  [/\bwannafreez\b/i, 'WannaFreeze'],
  [/\bcleanbrowsing\b/i, 'CleanBrowsing'],
  [/\bhopone\b/i, 'HopOne'],
  [/\binternal[\s-]*defence\b/i, 'Internal Defence'],
  [/\brazor[\s-]*host\b/i, 'Razor Host'],
  [/\bvoz.[\s-]*living\b/i, 'VoZ Living'],
  [/\bsmartly\.?io\b/i, 'Smartly'],
  [/\bhivecell\b/i, 'HiveCell'],
  [/\bignotus\b/i, 'Ignotus'],
  [/\bworldstream\.?com\b/i, 'WorldStream'],
  [/\btechland\.?nl\b/i, 'TechLand'],
  [/\bpurple\.?cloud\b/i, 'PurpleCloud'],
  [/\bfly[\s-]*data\b/i, 'FlyData'],
  [/\bxetux\b/i, 'XeTux'],
  [/\bmost?.?host\b/i, 'MostHost'],
  [/\bfly\.?net\b/i, 'Fly.net'],
  [/\bpurplefox\.?host\b/i, 'PurpleFox'],
  [/\bxetux\.?com\b/i, 'XeTux'],
  [/\bmerit\.?edu\b/i, 'Merit'],
  [/\bgen\\.?[xX]\b/i, 'GenX'],
  [/\balpha[\s-]*vps\.?eu\b/i, 'AlphaVPS'],
  [/\bhost-?eons\b/i, 'Hosteons'],
  [/\bstatic\.?host\b/i, 'StaticHost'],
  [/\bbthost\.?fi\b/i, 'BT Hosting'],
  [/\bm247[\s-]*europe\b/i, 'M247 Europe'],
  [/\bm247[\s-]*limited\b/i, 'M247'],
  [/\bsydata\.?eu\b/i, 'SY Data'],
  [/\bcloudro\.?host\b/i, 'Cloudro'],
  [/\bpath\.?net\b/i, 'Path.net'],
  [/\bgo\.?dark\b/i, 'GoDark'],
  [/\bgo\.?dark\b/i, 'GoDark'],
  [/\bproofplay\.?uk\b/i, 'ProofPlay'],
  [/\bmarcobardigli\b/i, 'MarcoBardigli'],
  [/\bmelbikomas\.?com\b/i, 'Melbikomas'],
  [/\bhostslim\.?nl\b/i, 'HostSlim'],
  [/\btechland\.?host\b/i, 'TechLand'],
  [/\bpreconfigure\b/i, 'Preconfigure'],
  [/\bsmartpick\.?com\b/i, 'SmallPick'],
  [/\bhostslayer\.?com\b/i, 'HostSlaye'],
  [/\bje\.?host\b/i, 'JE Host'],
  [/\bflight[\s-]*sim\.?host\b/i, 'FlightSimHost'],
  [/\bhostslim\.?eu\b/i, 'HostSlim'],
  // 国际酒店/地产类常见托管误报收口（按 isp 常见字符串）
  [/\bmarriott\b/i, 'Marriott'],
  [/\bhilton\b/i, 'Hilton'],
  [/\bhyatt\b/i, 'Hyatt'],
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
const USER_AGENT = 'Sub-Store-Entrance-ISP-Checker/3.0'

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

  const cacheEnabled = bool(args.cache, true) && !!cache
  const cacheTtl = int(args.cache_ttl, 300, 60, 2592000) * 1000

  const stats = { total: proxies.length, renamed: 0, cached: 0, failed: 0, requests: 0, dns: 0 }
  const nameParts = new Map()

  // 1. 过滤与识别目标节点
  const targets = []
  for (const proxy of proxies) {
    if (!proxy || !proxy.server || !proxy.name) continue
    const originalName = String(proxy.name)
    if (INFO_NODE_RE.test(originalName)) continue
    const flag = regionCode(regionFlag(originalName, emojiFallback))
    if (!flag && keepOriginal) continue
    targets.push({ proxy, originalName, flag })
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
    const hit = cacheEnabled ? cache.get(bodyCacheKey(target, batchEnabled, customApi, lang)) : null
    if (hit && typeof hit === 'object') {
      queryOf.set(target, hit)
      stats.cached++
    } else {
      pending.set(target, true)
    }
  }

  // 3. DNS 解析与批量/单条网络查询
  const limiter = makeLimiter(rateLimit, ms => $.wait(ms))
  const pendingList = [...pending.keys()]

  if (pendingList.length) {
    const resolvedIp = new Map()
    if (dnsEnabled) {
      const domains = pendingList.filter(t => !isIP(t))
      if (domains.length) {
        $.info(`[DNS] 用 DoH 解析 ${domains.length} 个域名入口（${dohUrl}）`)
        await pool(domains, concurrency, async domain => {
          try {
            const ip = await resolveDoh(domain)
            if (ip) resolvedIp.set(domain, ip)
          } catch (error) {
            $.error(`[DNS] ${domain} 解析失败: ${msg(error)}`)
          }
        })
      }
    }

    const queryTargetOf = new Map()
    for (const server of pendingList) {
      queryTargetOf.set(server, isIP(server) ? server : resolvedIp.get(server) || server)
    }

    const batchServers = []
    const singleServers = []
    for (const server of pendingList) {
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
      if (batchEnabled) {
        $.info(`[查询] ${singleServers.length} 个域名入口未解析出 IP，改用单条端点（由 ip-api 服务端解析）`)
      } else {
        $.info(`[查询] 单条端点 ${singleServers.length} 个目标（限流 ${rateLimit}/分钟）`)
      }
      await pool(singleServers, batchEnabled ? Math.min(concurrency, 3) : concurrency, async server => {
        try {
          storeBody(server, await querySingle(queryTargetOf.get(server)))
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

    const suffix = originalMarkers(item.originalName, base, numberSep) ||
      originalMarkers(item.originalName, entranceName, numberSep)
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
    `[汇总] 节点 ${stats.total} / 改名 ${stats.renamed} / 命中缓存 ${stats.cached} / 查询失败 ${stats.failed} / DoH ${stats.dns} / HTTP 请求 ${stats.requests}`
  )

  return proxies

  // ------------------------------------------
  // 辅助上下文函数
  // ------------------------------------------
  function storeBody(target, body) {
    if (!body || typeof body !== 'object') return
    queryOf.set(target, body)
    if (!cacheEnabled) return
    const ttl = body.status === 'fail' ? Math.min(cacheTtl, 600000) : cacheTtl
    cache.set(bodyCacheKey(target, batchEnabled, customApi, lang), body, ttl)
  }

  async function resolveDoh(domain) {
    const key = `isp-flag:doh:${hash(dohUrl)}:${domain}`
    if (cacheEnabled) {
      const hit = cache.get(key)
      if (typeof hit === 'string') return hit || null
    }
    const url = `${dohUrl}${dohUrl.includes('?') ? '&' : '?'}name=${encodeURIComponent(domain)}&type=A`
    const res = await $.http.get({ url, timeout, headers: { 'user-agent': USER_AGENT, accept: 'application/dns-json' } })
    stats.dns++
    const data = parseJson(res)
    const answers = data && Array.isArray(data.Answer) ? data.Answer : []
    const ips = []
    for (const answer of answers) {
      const value = String(answer && answer.data != null ? answer.data : '')
      if (isIPv4(value)) ips.push(value)
    }
    ips.sort(compareIPv4)
    const ip = ips[0] || ''
    // 与上次缓存不一致时提示入口 IP 漂移
    if (ip && cacheEnabled) {
      const prev = cache.get(key)
      if (typeof prev === 'string' && prev && prev !== ip) $.info(`[DNS] ${domain} 入口 IP 漂移: ${prev} -> ${ip}`)
    }
    // 成功缓存设定时长，失败仅缓存 10 秒防抖动
    if (cacheEnabled) cache.set(key, ip, ip ? cacheTtl : 10000)
    return ip || null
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
    for (;;) {
      await limiter.acquire()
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
      if (Number.isFinite(remaining) && remaining <= 0 && Number.isFinite(ttl) && ttl > 0) {
        limiter.penalize(ttl + 1)
        $.info(`[限流] 配额用尽，暂停 ${ttl + 1}s`)
      }
      if (status === 429) {
        const wait = Number.isFinite(ttl) && ttl > 0 ? ttl + 1 : 60
        limiter.penalize(wait)
        if (attempt++ < retries + 2) {
          $.info(`[限流] 收到 429，等待 ${wait}s 后重试`)
          continue
        }
        throw new Error('429 请求过于频繁')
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
function bodyCacheKey(target, batchEnabled, customApi, lang) {
  const ident = batchEnabled ? `batch:${IPAPI_BATCH_URL}:${lang}` : `single:${customApi || IPAPI_SINGLE_URL}:${lang}`
  return `isp-flag:v3:${hash(ident)}:${target}`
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
  // 关键词最优先：可纠正错旗和覆盖尾部无关短码 (如「美国 洛杉矶 CF」)
  for (const entry of REGION_MAP) if (entry.re.test(name)) return ccFlag(entry.cc)
  // 识别本脚本生成的压缩格式 (兼容大写、小写、历史 H 与 🏠)
  const compact = name.match(/(?:^| )([a-zA-Z]{2})(?:[-_ ]\d+)?(?: (?:🏠|[Hh]))?(?: \d+(?:\.\d+)?)?$/)
  if (compact) {
    const code = compact[1].toUpperCase() === 'UK' ? 'GB' : compact[1].toUpperCase()
    if (COUNTRY_CODES.has(code) && !(compact.index > 0 && WORD_LIKE_CODES.has(code) && compact[1] === code)) {
      return ccFlag(code)
    }
  }
  for (const rule of CODE_RULES) if (rule.bare && rule.bare.test(name)) return ccFlag(rule.cc)
  for (const rule of CODE_RULES) if (rule.numbered.test(name)) return ccFlag(rule.cc)

  const uncommon = name.match(/\b([A-Z]{2})(?:[-_ ]?\d{1,3})?\b/g) || []
  for (const token of uncommon) {
    const code = token.slice(0, 2)
    if (COUNTRY_CODES.has(code) && !REGION_MAP.some(entry => entry.cc === code) && !WORD_LIKE_CODES.has(code)) {
      return ccFlag(code)
    }
  }
  // 兜底：小写短码 (如域名中的 hk/us 子域)
  const lowerTokens = name.match(/(?:^|[^a-zA-Z])([a-z]{2})(?:\d{1,3})?(?=$|[^a-zA-Z])/g) || []
  for (const token of lowerTokens) {
    const code = token.replace(/[^a-z]/g, '').toUpperCase()
    // 小写短码只认非易撞词的代码（域名兜底，如 hk.example.com）
    if (COUNTRY_CODES.has(code) && !WORD_LIKE_CODES.has(code)) {
      return ccFlag(code)
    }
  }
  if (emojiFallback) {
    const matched = name.match(FLAG_EMOJI_RE)
    if (matched) return matched[0]
  }
  return ''
}

function regionCode(flag) {
  if (!flag) return ''
  const cc = Array.from(flag).map(char => String.fromCharCode(char.codePointAt(0) - 0x1F1E6 + 65)).join('')
  return cc === 'GB' ? 'UK' : cc
}

function originalMarkers(name, base, separator) {
  const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const numeric = '\\d+(?:\\.\\d+)?'

  // 识别历史输出 (支持 🏠、H/h、倍率)
  const previous = name.match(new RegExp(`^${escape(base)}(?:${escape(separator)}\\d+)? ((?:🏠|[Hh])(?: ${numeric})?|${numeric})$`, 'i'))
  if (previous) {
    return previous[1].replace(/^[hH]/, '🏠')
  }

  const home = /家宽|家寬|家庭宽带|家庭寬帶/.test(name) || name.includes('🏠')
  const rate = name.match(/(?:倍率\s*[:：=]?\s*\d+(?:\.\d+)?(?:\s*(?:倍|[xX×]))?(?![\d.a-zA-Z])|(?:^|[^\d.a-zA-Z])(?:\d+(?:\.\d+)?\s*(?:倍|[xX×])|[xX×]\s*\d+(?:\.\d+)?)(?![\d.a-zA-Z]))/)
  const multiplier = rate ? rate[0].match(/\d+(?:\.\d+)?/)[0] : ''

  return [home ? '🏠' : '', multiplier].filter(Boolean).join(' ')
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
  const out = []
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
