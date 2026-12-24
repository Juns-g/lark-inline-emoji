// lark-inline-emoji — Personal inline emoji favorites & local material library
// for Lark / Feishu Desktop (runs in preload/main JS world without mutating
// React-managed DOM nodes).
;(function () {
  'use strict';
  try {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    var TEST_MODE = Boolean(window.__LARK_INLINE_EMOJI_TEST__);
    if (!TEST_MODE) {
      try {
        if (window.top !== window) return;
      } catch (e) {
        return;
      }
      try {
        var pagePath = decodeURIComponent((window.location && window.location.pathname) || '');
        if (pagePath.indexOf('/webcontent/messenger/') === -1) return;
      } catch (e) {
        return;
      }
      if (window.__LARK_INLINE_EMOJI__) return;
    }

    var STYLE_ID = 'lark-inline-emoji-style';
    var PORTAL_ID = 'lark-inline-emoji-portal';
    var VERSION = '0.4.1';
    var FAV_LS_KEY = 'lark_inline_emoji_favorites_v1';
    var GROUPS_LS_KEY = 'lark_inline_emoji_groups_v1';
    var RECENT_LS_KEY = 'lark_inline_emoji_recent_v1';
    var REMOTE_PREVIEW_LS_KEY = 'lark_inline_emoji_remote_preview_v1';
    var SEED_DIGEST_KEY = 'lark_inline_emoji_seed_digest_v1';
    var IMAGE_ASSET_KEY = /^(?:v[23]_|img_)|\.(?:png|jpe?g|gif|webp)$/i;
    var REACTION_FILENAME = /\.(?:png|jpe?g|gif|webp)$/i;
    var PAGE_SIZE = 60;
    var RECENT_LIMIT = 60;
    var LIVE_POLL_MS = 8000;
    var SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
    var SAFE_IMAGE_KEY = /^[A-Za-z0-9_.-]{1,256}$/;
    var INLINE_KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
    var TABLE_KEY = /^(?:\d{5,}|(?!\d+$)[A-Za-z0-9][A-Za-z0-9_-]{1,63})$/;
    var CDN_BASE = 'https://s3-imfile.feishucdn.com/static-resource/v1/';
    var REACTION_BASE = 'https://sf3-cn.feishucdn.com/obj/lark-reaction-cn/';
    var BUILTIN_MARKET = {
      id: 'public-default', name: '公开表情市场', builtin: true,
      url: 'https://cdn.jsdelivr.net/gh/Juns-g/lark-inline-emoji-market@main/registry.json',
      fallbackUrl: 'https://raw.githubusercontent.com/Juns-g/lark-inline-emoji-market/main/registry.json',
    };
    var MARKET_STORAGE_KEY = 'lark_inline_emoji_markets_v1';
    var MARKET_CACHE_NAME = 'lark-inline-emoji-cache-v1';
    var DEFAULT_PREVIEW_BASES = { cdnBase: CDN_BASE, reactionCdnBase: REACTION_BASE };

    // ---------- Pure helpers (exported for unit tests) ----------
    function cleanLabel(raw) {
      var s = String(raw || '').trim();
      if (s.length > 2 && s.charAt(0) === '[' && s.charAt(s.length - 1) === ']') {
        s = s.slice(1, -1).trim();
      }
      return s;
    }

    function normalizeGroupName(raw) {
      return String(raw || '').trim().slice(0, 40).trim();
    }

    function parseKeysInput(raw) {
      var entries = [];
      var imageKeys = [];
      var seen = Object.create(null);
      var tokens = String(raw || '').split(/[\s,，;；\n]+/);
      for (var i = 0; i < tokens.length; i++) {
        var tok = tokens[i].trim();
        if (!tok) continue;
        var eq = tok.indexOf('=');
        var key = (eq > 0 ? tok.slice(0, eq) : tok).trim();
        var label = eq > 0 ? cleanLabel(tok.slice(eq + 1)) : '';
        if (!key || key.length > 128 || seen[key]) continue;
        seen[key] = true;
        if (IMAGE_ASSET_KEY.test(key)) {
          imageKeys.push(key);
        } else {
          entries.push({ key: key, label: label || key, imageKey: '' });
        }
      }
      return { entries: entries, imageKeys: imageKeys };
    }

    function normalizeFavorite(item) {
      if (!item || typeof item !== 'object') return null;
      var key = String(item.key || item.id || '').trim();
      if (!key || key.length > 128 || IMAGE_ASSET_KEY.test(key)) return null;
      var label = cleanLabel(item.label || item.text || '') || key;
      var imageKey = String(item.imageKey || '').trim();
      var imageUrl = String(item.imageUrl || '').trim();
      var addedAt = typeof item.addedAt === 'number' && isFinite(item.addedAt) ? item.addedAt : Date.now();
      return {
        key: key,
        label: label,
        imageKey: imageKey,
        imageUrl: imageUrl,
        addedAt: addedAt,
      };
    }

    function normalizeFavoriteGroups(groups) {
      if (!Array.isArray(groups)) return [];
      return groups.reduce(function (out, group) {
        if (!group || typeof group.name !== 'string' || !Array.isArray(group.keys)) return out;
        var name = normalizeGroupName(group.name);
        if (name) mergeFavoriteGroup(out, name, group.keys.map(function (key) {
          return typeof key === 'string' ? key.trim() : '';
        }).filter(Boolean), group.id);
        return out;
      }, []);
    }

    function mergeFavoriteGroup(groups, name, keys, importedId) {
      var index = groups.findIndex(function (g) { return g.name === name; });
      if (index !== -1) {
        var existing = groups[index];
        groups[index] = { id: existing.id, name: name, keys: Array.from(new Set(existing.keys.concat(keys))) };
        return existing.id;
      }
      var id = SAFE_ID.test(importedId || '') ? String(importedId) : legacyId(name);
      while (groups.some(function (g) { return g.id === id; })) id = legacyId(id);
      groups.push({ id: id, name: name, keys: Array.from(new Set(keys)) });
      return id;
    }

    function mergeFavorites(existing, incoming) {
      var byKey = Object.create(null);
      var order = [];
      var added = 0;
      var list = Array.isArray(existing) ? existing : [];
      for (var i = 0; i < list.length; i++) {
        var norm = normalizeFavorite(list[i]);
        if (!norm || byKey[norm.key]) continue;
        byKey[norm.key] = norm;
        order.push(norm.key);
      }
      var inc = Array.isArray(incoming) ? incoming : [];
      for (var j = 0; j < inc.length; j++) {
        var item = normalizeFavorite(inc[j]);
        if (!item) continue;
        var prev = byKey[item.key];
        if (!prev) {
          byKey[item.key] = item;
          order.push(item.key);
          added++;
        } else {
          // Backfill missing label / imageKey without reordering
          if ((!prev.label || prev.label === prev.key) && item.label && item.label !== item.key) {
            prev.label = item.label;
          }
          if (!prev.imageKey && item.imageKey) prev.imageKey = item.imageKey;
          if (!prev.imageUrl && item.imageUrl) prev.imageUrl = item.imageUrl;
        }
      }
      var out = [];
      for (var k = 0; k < order.length; k++) out.push(byKey[order[k]]);
      return { items: out, added: added };
    }

    function resolveImageUrls(item, catalog, options) {
      var native = item.imageKey ? 'native-resource://sdk/image?key=' + encodeURIComponent(item.imageKey) : '';
      if (!state.remotePreview && !(options && options.allowRemote)) return { primary: native, fallback: '' };
      var primary = '';
      var fallback = '';
      if (item.imageUrl) {
        primary = item.imageUrl;
      } else primary = native;
      if (item.imageKey) {
        var isReactionFile = REACTION_FILENAME.test(item.imageKey);
        var base = catalog
          ? (isReactionFile ? catalog.reactionCdnBase : catalog.cdnBase)
          : (isReactionFile ? REACTION_BASE : (/^(?:v[23]_|img_)/i.test(item.imageKey) ? CDN_BASE : ''));
        if (base) {
          var cdn = base + encodeURIComponent(item.imageKey);
          if (!primary) primary = cdn;
          else if (!fallback && cdn !== primary) fallback = cdn;
        }
      }
      return { primary: primary, fallback: fallback };
    }

    function expandCatalog(raw) {
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) return null;
      var kind = raw.kind === 'sticker-image' ? 'sticker-image' : 'inline';
      var groups = Array.isArray(raw.groups) ? raw.groups : [];
      var items = [];
      for (var i = 0; i < raw.items.length; i++) {
        var row = raw.items[i];
        if (Array.isArray(row)) {
          if (kind === 'inline') {
            var gIdx = typeof row[3] === 'number' ? row[3] : 0;
            var grp = groups[gIdx] || { id: 'g-1', name: '' };
            items.push({
              key: String(row[0] || ''),
              label: String(row[1] || row[0] || ''),
              imageKey: String(row[2] || ''),
              groupId: grp.id || 'g-1',
              groupName: grp.name || '',
            });
          } else {
            var sgIdx = typeof row[2] === 'number' ? row[2] : 0;
            var sgrp = groups[sgIdx] || { id: 'g-1', name: '' };
            items.push({
              imageKey: String(row[0] || ''),
              label: String(row[1] || row[0] || ''),
              groupId: sgrp.id || 'g-1',
              groupName: sgrp.name || '',
            });
          }
        } else if (row && typeof row === 'object') {
          items.push({
            key: row.key ? String(row.key) : undefined,
            label: String(row.label || row.key || row.imageKey || ''),
            imageKey: String(row.imageKey || ''),
            imageUrl: row.imageUrl ? String(row.imageUrl) : undefined,
            groupId: String(row.groupId || (groups[0] && groups[0].id) || 'g-1'),
            groupName: String(row.groupName || (groups[0] && groups[0].name) || ''),
          });
        }
      }
      return {
        id: String(raw.id || ''),
        name: String(raw.name || raw.id || ''),
        kind: kind,
        order: typeof raw.order === 'number' ? raw.order : 100,
        cdnBase: raw.cdnBase || '',
        reactionCdnBase: raw.reactionCdnBase || '',
        groups: groups,
        items: items,
      };
    }

    // Common GB2312 characters and catalog labels, romanized with Unicode ICU Han-Latin.
    // ICU data license: https://www.unicode.org/license.txt (see README).
    var PINYIN = [
      'a啊阿 ai哀哎唉埃挨捱欸爱癌皑矮碍艾蔼隘 an俺埯安岸按揞暗案氨胺谙鞍 ang昂盎肮 ao傲凹坳奥懊拗敖澳熬翱袄 ba八叭吧坝巴扒把拔捌爸疤笆罢耙芭茇菝跋霸靶 bai佰拜捭摆柏白百稗败 ban伴办半坂扮扳拌搬斑板版班瓣绊般阪颁 bang傍帮梆棒榜磅绑膀蒡蚌谤邦镑 ',
      'bao保勹包堡宝报抱暴爆胞苞葆薄褒豹雹饱鲍 bei倍北卑呗备孛悲惫杯焙狈碑背蓓被贝辈邶钡陂 ben坌奔本畚笨苯 beng崩泵甭绷蹦迸 bi俾匕吡哔壁币庇弊彼必敝比毕毖毙痹碧笔臂荜荸萆蓖蔽薜逼避鄙闭陛鼻 bian便匾卞变弁扁编苄贬辨辩辫边遍鞭 biao彪标膘表 ',
      'bie别憋瘪鳖 bin傧宾彬摈斌滨濒 bing丙兵冫冰并摒柄炳病禀秉邴饼 bo亳伯剥勃博卜帛拨搏播波渤玻箔脖膊舶菠钵铂驳 bu不卟哺埔埠布怖捕步簿补部 ca擦 cai彩才材猜睬菜蔡裁财踩采 can参惨惭掺残灿蚕餐 cang仓伧沧舱苍藏 cao操曹槽糙艹草 ce侧册厕测策 ',
      'ceng层曾蹭 cha叉察岔差插搽查碴茬茶诧 chai侪拆柴豺 chan产冁搀缠蒇蝉谄谗铲阐颤馋 chang伥倡偿厂唱场尝常敞昌猖畅肠苌菖鬯 chao吵嘲巢抄朝潮炒超钞 che坼彻扯掣撤澈车 chen尘忱抻晨沉臣衬谌谶趁辰郴陈 ',
      'cheng丞乘呈城埕惩成承撑橙澄秤称程诚逞骋 chi侈傺叱吃哧坻墀尺弛彳持斥池炽痴翅耻茌赤迟驰齿 chong充冲宠崇茺虫 chou丑仇俦愁抽畴瞅稠筹绸臭踌酬 chu亍储出刍初厨处搐楚橱滁畜矗础触躇锄除雏 chuai揣搋 chuan串传喘川椽穿船 chuang创幢床疮窗闯 ',
      'chui吹垂捶椎炊锤陲 chun唇春椿淳纯莼蠢醇 chuo戳绰 ci伺刺呲慈次此瓷疵磁茈茨词赐辞雌 cong丛从匆囱聪苁葱 cou凑 cu促簇粗蔟醋 cuan撺汆窜篡蹿 cui催啐崔摧淬瘁粹翠脆萃 cun存寸村 cuo厝挫措搓撮磋错 da哒大打搭瘩答耷达 ',
      'dai代傣呆呔埭带待怠戴歹殆甙袋贷逮 dan丹但儋单弹惮担掸旦氮淡耽胆萏蛋诞郸 dang党凼宕当挡档荡菪谠 dao倒刀刂到叨导岛悼捣盗祷稻蹈道 de地得德的 deng凳灯登瞪等蹬邓 di低堤嫡帝底弟抵敌氐涤滴狄笛第籴缔翟荻蒂诋谛迪递邸 ',
      'dian佃典坫垫奠店惦掂殿淀滇点电甸碘阽靛颠 diao凋刁叼吊掉碉调钓雕 die叠垤堞揲爹碟蝶谍跌迭 ding丁仃叮定盯订钉锭顶鼎 diu丢 dong东侗冬冻动咚垌恫懂栋洞董 dou兜抖斗痘蔸豆逗都陡 du嘟堵妒度杜毒渡犊独督睹肚芏读赌镀 duan断段短端缎锻 ',
      'dui兑堆对队 dun吨囤墩敦盾蹲遁钝顿 duo剁咄哆哚垛堕多夺惰掇朵舵跺躲 e俄厄呃噩垩娥峨恶扼苊莪萼蛾讹谔遏鄂额饿鹅 ei诶 en恩摁蒽 er二佴儿尔洱而耳贰饵 fa乏伐发垡法珐筏罚阀 fan凡反帆樊泛烦犯番矾繁翻范蕃藩蘩贩返钒饭 fang仿匚坊妨房放方纺肪芳访邡防 ',
      'fei匪吠啡废沸肥肺芾菲诽费非飞 fen份偾分吩坟奋忿愤氛汾焚粉粪纷芬酚 feng丰俸冯凤唪奉封峰枫烽疯缝葑蜂讽逢酆锋风 fou否 fu付伏佛俘俯傅凫副匐呋呒咐复夫妇孵富幅府弗扶抚拂拊敷斧服氟浮涪父甫福符缚肤腐腑腹芙苻茯莩菔袱覆讣负赋赴辅辐郛釜阜阝附 ga呷嘎噶尬 ',
      'gai丐垓改概溉盖该钙陔 gan坩尴干感擀敢杆柑甘秆竿肝苷赣赶 gang冈刚岗杠港纲缸肛钢 gao告搞皋睾稿篙糕羔膏藁诰郜镐高 ge个仡割各咯哥哿圪塥戈搁格歌疙胳葛铬阁隔革鬲鸽 gei给 gen亘哏根茛跟 geng哽埂庚更梗羹耕耿 ',
      'gong供公共功宫工巩廾弓恭拱攻汞贡躬龚 gou佝勾垢够构沟狗苟诟购钩 gu估古呱咕嘏固姑孤故沽箍股菇菰蛊诂谷辜雇顾骨鼓 gua刮剐卦寡挂瓜褂诖 guai乖怪拐掴 guan倌关冠官惯掼棺灌管罐莞观贯馆 guang光咣广逛 gui傀刽刿匦圭归柜桂炔瑰癸硅规诡贵跪轨闺鬼龟 ',
      'gun丨棍滚衮辊 guo呙国埚果裹过郭锅馘 ha哈蛤 hai亥咳嗨孩害氦海还骇骸 han函含喊寒悍憨憾捍撖撼旱汉汗涵焊罕翰菡邗邯酣韩 hang夯杭航 hao号嚎壕好毫浩耗蒿薅豪貉郝 he何劾合呵和喝壑核河涸盒禾荷菏褐诃贺赫阂鹤 hei嘿黑 hen很恨狠痕 ',
      'heng亨哼恒横蘅衡 hong哄宏弘洪烘红荭蕻薨虹訇讧轰鸿黉 hou侯候厚后吼喉堠猴 hu乎互冱呼唬唿壶弧忽户护沪湖狐瑚糊胡葫虎蝴 hua划化华哗滑猾画花话 huai坏徊怀槐淮 huan唤奂宦幻患换擐桓欢涣焕环痪缓萑豢郇 huang凰幌恍惶慌晃煌皇磺簧荒蝗谎隍黄 ',
      'hui会卉咴哕回徽恢悔惠慧挥晦毁汇灰烩秽绘茴荟蕙蛔讳诙诲贿辉 hun婚昏浑混荤诨魂 huo伙劐惑或攉活火祸获藿豁货霍 ji丌乩亟伎佶偈冀几击剂剞即及叽吉咭哜唧圾基墼妓姬嫉季寂寄己忌急悸技挤掎既机极棘汲济激畸疾祭积稽箕籍级纪继绩缉肌脊芨芰荠蒺蓟蕺藉计讥记诘辑迹际集饥鸡 ',
      'jia价伽佳假加嘉夹嫁家架枷甲稼茄荚葭贾郏钾颊驾 jian件俭健僭兼减剑剪坚奸尖建拣捡搛柬检歼涧渐溅煎监硷碱笺简箭缄肩舰艰茧荐菅蒹见谏谫贱践鉴键间饯 jiang僵匠奖姜将桨江浆疆茳蒋讲酱降 jiao交佼侥僬剿叫娇挢搅教椒浇焦狡矫礁窖绞缴胶脚艽茭蕉角轿较郊酵铰饺骄 ',
      'jie介借劫卩姐届戒截拮捷接揭杰洁界疥皆睫秸竭结节芥街解讦诫阶 jin仅今劲卺堇尽巾斤晋津浸烬禁筋紧荩襟谨近进金锦靳 jing井京儆兢净刭境径惊敬景晶痉睛竞竟粳精经茎荆菁警镜阱靓靖静颈鲸 jiong冂炯窘 jiu久九僦厩咎就揪救旧灸玖疚究纠臼舅酒韭 ',
      'ju举俱倨具剧句咀局居巨惧拒拘据掬桔沮炬狙疽矩聚苣苴莒菊菹讵距踞锯鞠驹 juan倦卷娟捐眷绢鄄鹃 jue倔决劂厥嚼抉掘撅攫爵矍绝蕨觉诀谲 jun俊军君均峻捃浚竣菌郡钧骏 ka佧卡咔咖喀 kai凯剀垲开慨揩楷蒈 kan侃刊勘坎堪槛看砍莰 kang亢伉康慷扛抗炕糠 ',
      'kao拷烤考靠 ke克刻可嗑坷壳客柯棵渴磕科苛课颗 ken啃垦恳肯 keng吭坑 kong倥孔恐控空 kou口叩寇扣抠芤蔻 ku刳哭堀库枯窟苦裤酷骷 kua侉垮夸挎胯跨 kuai侩哙块快筷蒯郐 kuan宽款 kuang况匡哐圹夼旷框狂眶矿筐诓诳邝 ',
      'kui亏匮夔奎岿愧揆溃盔窥葵蒉隗馈馗魁 kun困坤捆昆 kuo廓扩括阔 la剌啦喇垃拉腊蜡辣 lai来莱赖 lan兰婪懒拦揽栏滥澜烂篮缆蓝览谰阑 lang廊朗榔浪狼琅莨蒗郎 lao佬劳唠姥捞涝潦烙牢老酪 le乐了仂叻肋 lei儡勒垒擂泪磊类累羸蕾诔镭雷 leng冷塄棱楞 ',
      'li丽例俐俚俪傈利力励历厉厘吏呖哩坜李栗梨沥漓犁狸理璃痢砾礼离立篱粒苈荔莅莉蓠藜郦里隶鲤黎 lia俩 lian奁帘廉怜恋敛涟炼练联脸莲蔹连链镰 liang两亮凉墚晾梁粮粱良谅辆量 liao僚寥尥廖撂撩料燎疗聊蓼辽镣 lie冽列劣咧埒捩烈猎裂 ',
      'lin临凛吝啉拎林淋琳磷蔺赁邻霖鳞 ling令伶凌另呤岭灵玲羚苓菱酃铃陵零领龄 liu六刘柳榴流溜琉留瘤硫馏 long咙垄垅拢窿笼聋茏陇隆龙 lou偻娄搂楼漏篓蒌陋髅 lu侣卢卤吕垆屡履庐录律戮捋掳撸旅氯滤潞炉率碌禄绿缕芦虏虑赂路铝陆露颅驴鲁鹿麓 luan乱卵孪峦挛滦脔 ',
      'lun仑伦抡沦纶论轮 luo倮摞洛箩络罗荦萝落螺蠃裸逻锣骆骡 lve掠略 ma吗唛嘛妈玛码蚂马骂麻 mai买劢卖埋脉荬迈麦 man墁慢曼满漫瞒蔓蛮谩馒 mang忙氓盲芒茫莽邙 mao冒卯帽毛猫矛茂茅茆袤貌贸铆锚 me么 mei妹媒媚寐昧枚梅每没煤玫眉美莓酶镁霉 ',
      'men们扪门闷 meng勐孟梦檬猛甍盟瞢萌蒙锰 mi冖咪密幂弥泌眯秘米糜芈蘼蜜觅谜谧迷醚靡 mian免冕勉娩棉眠绵缅面 miao喵妙庙描渺瞄秒苗藐 mie乜咩灭蔑 min悯抿敏民皿苠闽 ming冥名命明茗螟铭鸣 miu谬 mo墨寞抹摩摸摹末模沫漠磨膜茉莫蓦蘑谟陌魔默 ',
      'mou侔哞某牟谋 mu亩仫募坶墓姆幕慕拇暮木母牡牧目睦穆苜 n嗯 na呐哪娜拿捺纳那钠 nai乃奈奶氖耐艿萘鼐 nan南男难 nang囊攮 nao呶垴孬恼挠淖脑闹 ne呢讷 nei内馁 nen嫩 neng能 ni伲你倪匿坭妮尼拟泥溺腻逆霓 nian埝年廿念拈捻撵碾蔫辗 ',
      'niang娘酿 niao尿茑鸟 nie啮孽捏涅聂蘖镊镍陧 nin您 ning佞凝咛宁拧柠泞狞 niu扭牛纽钮 nong侬农哝弄浓脓 nu努女奴怒 nuan暖 nuo傩喏懦挪搦糯诺 nve疟虐 o哦 ou偶呕欧殴沤藕讴鸥 pa啪帕怕爬琶葩趴 pai俳哌徘拍排派湃牌蒎 ',
      'pan判叛拚攀潘畔盘盼磐 pang乓庞旁耪胖 pao刨匏咆抛泡炮袍跑 pei佩呸培沛胚裴赔配陪 pen喷盆 peng堋彭抨捧朋棚澎烹砰硼碰篷膨蓬鹏 pi丕仳僻劈匹啤圮坯埤屁批披擗毗琵疲痞皮砒脾芘譬辟邳郫陴霹鼙 pian偏片篇谝骗 piao剽漂瓢票飘 pie丿撇瞥苤 ',
      'pin品拼聘贫频 ping乒俜凭坪屏平瓶苹萍评 po叵坡婆泊泼破粕迫鄱颇魄 pou剖掊裒 pu仆匍圃扑普曝朴浦瀑脯莆菩葡蒲谱铺 qi七乞亓企俟其凄启器圻奇契妻岂崎弃戚旗期柒栖棋欺歧气汽沏泣淇漆畦砌祁祈脐芑芪萁萋葺蕲讫起迄骑齐 qia恰掐洽葜 ',
      'qian乾仟佥倩凵前千堑嵌扦掮欠歉浅潜牵签芊芡茜谦谴迁遣钎钱钳铅阡黔 qiang呛墙强抢枪羌腔蔷 qiao乔侨俏劁峭巧悄撬敲桥橇瞧窍翘荞诮谯锹鞘 qie且切怯窃郄 qin亲侵勤吣寝揿擒沁琴禽秦芩芹钦 qing倾卿庆情擎晴氢氰清苘请轻青顷 qiong琼穷芎茕邛 ',
      'qiu丘俅囚巯求泅球秋邱酋 qu劬区去取娶屈曲渠蕖蘧蛆诎趋趣躯驱龋 quan全券劝圈拳权泉犬痊荃诠醛颧 que却榷瘸确缺雀鹊 qun群裙 ran冉染然燃苒 rang嚷壤攘瓤让 rao扰绕荛饶 re惹热 ren人亻仁仞任刃壬妊忍纫荏葚认韧 reng仍扔 ri日 ',
      'rong冗容戎溶熔绒茸荣蓉融 rou揉柔肉 ru乳儒入如孺汝茹蓐薷蠕褥辱 ruan软阮 rui瑞芮蕊蕤锐 run润闰 ruo偌弱若 sa仨卅撒洒萨 sai塞腮赛鳃 san三伞叁散 sang丧嗓搡桑 sao埽嫂扫搔骚 se啬涩瑟色 sen森 seng僧 ',
      'sha傻刹厦唼啥杀沙煞砂纱莎 shai晒筛 shan删剡善埏山扇擅杉汕煽珊缮膳芟苫衫讪赡鄯闪陕 shang上伤商垧墒尚晌裳赏 shao劭勺哨少捎梢烧稍绍芍苕邵韶 she佘厍奢射慑摄涉社舌舍蛇设赊赦 shei谁 shen什伸呻哂娠婶审慎沈深渗甚申砷神绅肾莘诜谂身 ',
      'sheng剩升圣声牲生甥盛省绳胜 shi世事仕似使侍势匙十史嗜噬埘士失始实室尸屎市师式弑恃拭拾施时是柿氏湿狮矢石示莳蓍虱蚀视誓识试诗谥适逝释食饰驶 shou兽受售守寿手扌授收瘦首 shu书倏叔塾墅孰属庶恕戍抒摅数暑曙术束枢树梳殊淑漱熟疏竖署舒菽蔬薯蜀赎输述黍鼠 ',
      'shua刷耍 shuai帅摔甩衰 shuan拴栓 shuang双爽霜 shui水睡税 shun吮瞬舜顺 shuo搠朔烁硕蒴说 si丝兕厮厶司咝嗣嘶四寺巳思撕斯死私肆饲 song凇宋怂松耸菘讼诵送颂 sou叟嗽搜擞艘薮 su俗僳塑夙宿溯粟素肃苏蔌诉谡速酥 suan算蒜酸 ',
      'sui岁碎祟穗绥荽虽谇遂隋随隧髓 sun孙损笋荪 suo唆唢所梭琐索缩蓑锁 ta他塌塔她它拓挞獭踏蹋 tai台太态抬汰泰胎苔薹邰酞 tan叹坍坛坦探摊檀毯滩潭炭痰瘫碳袒谈谭贪郯 tang倘傥唐堂塘搪棠汤淌烫糖膛趟躺 tao啕套掏桃涛淘滔绦萄讨逃陶鼗 te忒特 ',
      'teng疼腾藤誊 ti体倜剃剔啼嚏屉惕提替梯涕荑踢蹄锑题 tian填天恬掭添甜田腆舔 tiao佻挑条眺跳迢 tie帖萜贴铁 ting亭停厅听庭廷挺汀烃艇莛葶 tong仝佟僮同彤捅桐桶痛瞳童筒统茼通酮铜 tou亠偷头投透 tu兔凸吐图土堍屠徒涂秃突荼菟途 tuan团抟湍 ',
      'tui推腿蜕褪退颓 tun吞屯氽臀 tuo乇佗唾坨妥托拖椭脱陀驮驼鸵 wa佤哇娃挖洼瓦蛙袜 wai外歪 wan万丸剜婉完宛弯惋挽晚湾烷玩皖碗腕芄菀豌顽 wang亡妄往忘旺望枉汪王网罔 wei为伟伪位偎卫危味唯喂围圩委威尉尾巍微惟慰未桅渭潍畏纬维胃苇萎葳蔚薇诿谓违隈韦魏 ',
      'wen刎吻文温瘟稳紊纹蚊问闻 weng嗡瓮翁蓊蕹 wo倭卧我挝握斡沃涡窝莴蜗 wu乌五仵伍侮兀务勿午吴吾呜唔圬坞屋巫悟戊捂无晤梧武毋污物舞芜芴诬误邬钨阢雾 xi习僖兮吸唏喜嘻夕奚媳希席息悉惜戏昔晰析檄汐洗溪烯熄熙牺犀矽硒稀系细膝菥葸蓰袭西郗铣锡隙隰 ',
      'xia下侠匣吓夏峡暇狭瞎虾辖霞 xian仙先冼县咸嫌宪弦掀显涎献现纤线羡腺舷苋莶藓衔贤锨闲限险陷馅鲜 xiang乡享像厢向响巷想橡湘相祥箱翔芗葙襄详象镶项香 xiao哓哮啸嚣孝宵小效晓校消淆硝笑肖萧销霄 xie些亵偕写勰协卸屑懈挟携撷斜械楔歇泄泻燮胁薤蝎蟹谐谢邪鞋 ',
      'xin信囟心忻新欣芯薪衅辛锌馨 xing兴刑型姓幸形性惺擤星杏猩腥荇荥行邢醒陉 xiong兄凶匈汹熊胸雄 xiu休修咻嗅朽秀绣羞袖锈 xu勖叙吁嘘墟婿序徐恤戌旭絮绪续蓄蓿虚许诩酗需须 xuan儇喧宣悬揎旋炫玄癣眩绚萱谖轩选 xue削学穴薛血谑雪靴 ',
      'xun勋埙寻巡巽循旬殉汛熏荀荨蕈薰训讯询迅逊驯 ya丫亚伢压吖呀哑垭崖押揠涯牙芽蚜衙讶轧雅鸦鸭 yan严俨偃兖厌厣咽唁堰奄宴岩延彦掩沿淹演炎烟焉焰燕盐眼研砚艳芫菸蜒衍言讠谚谳赝郾鄢阉阎雁颜验 yang仰佯养央扬杨样殃氧洋漾疡痒秧羊阳鸯 ',
      'yao吆咬夭妖姚尧摇爻瑶窑耀腰舀药要谣遥邀钥 ye业也冶叶噎夜掖揶曳椰液爷耶腋谒邺野靥页 yi一义乙亦亿以仪伊佚佾依倚刈劓医呓咦咿圯埸壹夷奕姨宜屹已异弈弋彝役忆意懿抑挹揖易椅毅沂溢疑疫益矣移绎翌翼肄胰臆艺苡薏蚁衣裔议译诒诣谊逸遗邑铱颐 ',
      'yin印吟吲因垠堙姻寅尹廴引殷淫胤茚茵荫鄞银阴隐音饮 ying嘤婴嬴应影撄映樱盈硬缨英茔荧莹莺萤营萦蓥蝇赢迎郢颖鹰 yo哟 yong佣俑勇咏墉壅庸恿拥永泳涌用痈臃蛹踊雍 you优佑侑卣又友右呦尢尤幼幽忧悠攸有油游犹由莜莠莸诱邮酉釉铀 ',
      'yu与予于伛余俞俣喻域娱宇寓屿峪御愈愉愚揄榆欲毓浴淤渔渝煜狱玉盂禹禺羽育舆芋萸蓣虞裕誉语谀谕豫迂逾遇郁隅雨预驭鱼 yuan元冤原员园圆垣垸塬怨愿掾援渊源猿缘苑袁辕远院鸳 yue岳悦曰月粤约越跃阅龠 yun云允匀孕晕耘芸蕴运郓郧酝陨韵 za匝咂咋拶杂砸 ',
      'zai再哉在宰栽灾载 zan咱攒暂赞 zang奘脏葬赃 zao凿唣噪早枣澡灶燥皂糟藻蚤躁造遭 ze仄则啧择泽责赜 zei贼 zen怎谮 zeng增憎赠 zha乍吒咤哳喳扎揸札柞栅榨渣炸眨诈铡闸 zhai债宅寨摘斋窄 zhan占展崭战搌斩栈毡沾湛盏瞻站粘绽蘸詹谵 ',
      'zhang丈仉仗帐张彰掌杖樟涨漳瘴章胀账鄣长障 zhao兆召啁找招昭沼照爪罩肇诏赵 zhe哲折摺浙着者著蔗蛰谪辙这遮锗 zhen侦圳振斟枕珍甄疹真砧臻蓁诊贞针镇阵震 zheng争帧征怔拯挣政整正狰症睁蒸证诤郑 ',
      'zhi之侄值制卮只吱址埴峙帜志执指挚掷摭支旨智枝植止殖汁治滞炙痔直知秩稚窒纸织置职肢脂至致芝芷蜘质趾郅陟 zhong中仲众冢忠盅种终肿衷重钟 zhou周咒宙州帚昼洲皱粥肘舟荮诌轴骤 zhu丶主伫住侏助嘱拄朱柱株注烛煮猪珠瞩祝竹筑苎茱蛀蛛诛诸贮逐邾铸驻 zhua抓 ',
      'zhuai拽 zhuan专啭撰砖篆赚转 zhuang壮妆庄撞桩状装 zhui坠缀赘追锥 zhun准谆 zhuo倬卓啄拙捉擢桌浊灼茁诼酌 zi仔兹咨姿子字孜淄渍滋滓籽紫自谘资龇 zong偬宗总棕粽纵综踪鬃 zou奏揍诹走邹鄹陬 zu俎卒族祖租组诅足阻 zuan攥纂钻 ',
      'zui嘴最罪蕞醉 zun尊撙遵 zuo佐作做唑坐左座昨琢阼',
    ].join('');

    var pinyinByChar;

    function matchEmojiQuery(item, query, extraNames) {
      var q = String(query || '').trim().toLowerCase();
      if (!q) return true;
      var fields = [item.label, item.name, item.key, item.id, item.imageKey, item.groupName].concat(extraNames || []);
      var needle = q.normalize('NFD').replace(/u\u0308/g, 'v').replace(/[\u0300-\u036f\s'’-]+/g, '');
      for (var i = 0; i < fields.length; i++) {
        if (!fields[i]) continue;
        var text = String(fields[i]).toLowerCase();
        if (text.includes(q)) return true;
        if (!/^[a-z0-9]+$/.test(needle) || !/[\u3400-\u9fff]|[\u{20000}-\u{323af}]/u.test(text)) continue;
        if (!pinyinByChar) {
          pinyinByChar = Object.create(null);
          PINYIN.split(' ').forEach(function (entry) {
            var syllable = /^[a-z]+/.exec(entry)[0];
            for (var c of entry.slice(syllable.length)) pinyinByChar[c] = syllable;
          });
        }
        var full = '';
        var initials = '';
        for (var char of text) {
          var syllable = pinyinByChar[char];
          if (syllable) { full += syllable; initials += syllable[0]; }
          else if (/[a-z0-9]/.test(char)) { full += char; initials += char; }
          else if (!/[\s\-_'’]/.test(char)) { full += ' '; initials += ' '; }
        }
        if (full.includes(needle) || initials.includes(needle)) return true;
      }
      return false;
    }

    function filterCatalogItems(catalog, groupId, query) {
      if (!catalog || !Array.isArray(catalog.items)) return [];
      return catalog.items.filter(function (item) {
        return (!groupId || item.groupId === groupId) && matchEmojiQuery(item, query);
      });
    }

    function resolvePackUrl(value, base) {
      if (typeof value !== 'string' || !value.trim() || (!base && !/^https:\/\//i.test(value.trim()))) return '';
      try {
        var url = new URL(value.trim(), base);
        if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
      } catch (e) {}
      return '';
    }

    function legacyId(seed) {
      var hash = 2166136261;
      for (var i = 0; i < seed.length; i++) hash = Math.imul(hash ^ seed.charCodeAt(i), 16777619);
      return 'legacy-' + (hash >>> 0).toString(16);
    }

    function normalizeRemoteCatalog(raw, sourceUrl) {
      if (!raw || typeof raw !== 'object') return null;
      var directory = Array.isArray(raw) && raw.length && raw.every(function (group) {
        return group && typeof group.name === 'string' && Array.isArray(group.items);
      });
      if (directory) {
        raw = { id: legacyId(sourceUrl || JSON.stringify(raw)), name: 'Naiwa 表情目录', kind: 'inline', groups: raw,
          cdnBase: CDN_BASE, reactionCdnBase: REACTION_BASE };
      }
      var legacy = Array.isArray(raw.emojiData);
      var id = String(raw.id || (legacy && legacyId(sourceUrl || JSON.stringify(raw))) || '');
      var name = cleanLabel(raw.name) || (legacy ? '贴纸词库' : '');
      if (!SAFE_ID.test(id) || !name || (!legacy && raw.kind && !['inline', 'sticker-image'].includes(raw.kind))) return null;
      var kind = legacy || raw.kind === 'sticker-image' ? 'sticker-image' : 'inline';
      var groups = legacy ? raw.emojiData.map(function (set, index) {
        if (!set || !Array.isArray(set.emojis)) return null;
        var first = set.emojis.find(function (it) { return it && typeof it.text === 'string' && it.text.trim(); });
        return { id: set.setId, name: first ? cleanLabel(first.text).slice(0, 16) : '分组 ' + (index + 1), items: set.emojis };
      }) : (Array.isArray(raw.groups) ? raw.groups : []);
      var seen = new Set();
      var byGroup = new Map();
      var items = [];
      var outputGroups = [];
      function add(row, group, index) {
        if (!row || typeof row !== 'object') return;
        var inline = kind === 'inline';
        var tuple = Array.isArray(row);
        var key = inline ? String((tuple ? row[0] : row.key || row.id || row.emojiKey) || '').trim() : '';
        var imageKey = String((tuple ? row[inline ? 2 : 0] : row.imageKey || (!inline && row.key)) || '').trim();
        if (!SAFE_IMAGE_KEY.test(imageKey)) imageKey = '';
        var imageUrl = resolvePackUrl(row.imageUrl, sourceUrl);
        if (inline && (!INLINE_KEY.test(key) || IMAGE_ASSET_KEY.test(key))) return;
        var identity = inline ? key : imageKey || imageUrl;
        var gid = String((group && group.id) || row.groupId || 'g-' + (index + 1));
        var uniqueKey = directory ? gid + ':' + identity : identity;
        if (!identity || seen.has(uniqueKey)) return;
        seen.add(uniqueKey);
        var gname = (directory ? normalizeGroupName(group.name) : cleanLabel((group && group.name) || row.groupName)) || '分组 ' + (index + 1);
        if (!byGroup.has(gid)) {
          var meta = { id: gid, name: gname, count: 0 };
          byGroup.set(gid, meta);
          outputGroups.push(meta);
        }
        var outputGroup = byGroup.get(gid);
        outputGroup.count++;
        var item = { label: cleanLabel(tuple ? row[1] : row.label || row.text || (directory && row.name)) || identity, imageKey: imageKey,
          groupId: gid, groupName: outputGroup.name };
        if (key) item.key = key;
        if (imageUrl) item.imageUrl = imageUrl;
        items.push(item);
      }
      groups.forEach(function (group, i) {
        if (!group || !Array.isArray(group.items)) return;
        if (directory) group = { id: 'g-' + (i + 1), name: group.name, items: group.items };
        group.items.forEach(function (row) { add(row, group, i); });
      });
      if (Array.isArray(raw.items)) raw.items.forEach(function (row) {
        var i = Array.isArray(row) ? Number(row[kind === 'inline' ? 3 : 2]) || 0 : 0;
        var group = Array.isArray(row) ? groups[i] : (row && row.groupId ? groups.find(function (g) {
          return g && String(g.id) === String(row.groupId);
        }) : groups[0]);
        add(row, group, i);
      });
      if (!items.length) return null;
      function base(value, fallback) {
        var url = resolvePackUrl(value || fallback, sourceUrl);
        return url && (url.endsWith('/') ? url : url + '/');
      }
      return { id: id, name: name, kind: kind, groups: outputGroups, items: items,
        _marketMedia: Boolean(sourceUrl),
        order: typeof raw.order === 'number' ? raw.order : 100,
        cdnBase: base(raw.cdnBase, legacy ? CDN_BASE : ''),
        reactionCdnBase: base(raw.reactionCdnBase, legacy ? REACTION_BASE : '') };
    }

    function parseMarketRegistry(raw, registryUrl) {
      if (!raw || !resolvePackUrl(registryUrl)) return null;
      if (Array.isArray(raw.packs)) {
        if (raw.v !== 1 || !SAFE_ID.test(raw.id || '') || typeof raw.name !== 'string' || !raw.name.trim()) return null;
        var seen = new Set();
        var packs = raw.packs.reduce(function (out, p) {
          if (!p || typeof p.id !== 'string' || !SAFE_ID.test(p.id) || typeof p.name !== 'string' || !p.name.trim() || seen.has(p.id)) return out;
          var url = resolvePackUrl(p.packUrl || p.url, registryUrl);
          if (!url || (p.kind && !['inline', 'sticker-image'].includes(p.kind))) return out;
          seen.add(p.id);
          var probeKeys = Array.isArray(p.probeKeys)
            ? p.probeKeys.map(function (k) { return String(k || '').trim(); })
              .filter(function (k) { return INLINE_KEY.test(k) && !IMAGE_ASSET_KEY.test(k); }).slice(0, 8)
            : [];
          out.push({ id: p.id, name: p.name, description: cleanLabel(p.description), scope: p.scope,
            probeKeys: probeKeys,
            kind: p.kind || 'inline', count: Number.isSafeInteger(p.count) && p.count >= 0 ? p.count : null,
            tags: Array.isArray(p.tags) ? p.tags.filter(function (tag) { return typeof tag === 'string'; }) : [],
            coverUrl: resolvePackUrl(p.coverUrl, registryUrl), version: String(p.version || ''), packUrl: url });
          return out;
        }, []);
        if (raw.packs.length && !packs.length) return null;
        return { id: raw.id, name: raw.name, description: cleanLabel(raw.description), updatedAt: raw.updatedAt, packs: packs };
      }
      var cat = normalizeRemoteCatalog(raw, registryUrl);
      if (!cat) return null;
      var desc = cleanLabel(raw.description);
      var singleProbes = Array.isArray(raw.probeKeys)
        ? raw.probeKeys.map(function (k) { return String(k || '').trim(); })
          .filter(function (k) { return INLINE_KEY.test(k) && !IMAGE_ASSET_KEY.test(k); }).slice(0, 8)
        : [];
      return { id: cat.id, name: cat.name, description: desc, packs: [{ id: cat.id, name: cat.name, description: desc,
        kind: cat.kind, scope: raw.scope, probeKeys: singleProbes, count: cat.items.length,
        coverUrl: resolvePackUrl(raw.coverUrl, registryUrl),
        tags: Array.isArray(raw.tags) ? raw.tags.filter(function (tag) { return typeof tag === 'string'; }) : [],
        version: String(raw.version || ''), packUrl: registryUrl, catalog: cat }] };
    }

    var IMPORT_ATTRS = ['data-lark-emoji-key', 'data-emotion-key', 'data-emoji-key', 'data-emoji', 'data-emotion'];

    function extractImageKeyFromSrc(src) {
      var s = String(src || '').trim();
      if (!s) return '';
      var m = s.match(/[?&]key=([^&#]+)/);
      if (m) {
        var decoded = '';
        try { decoded = decodeURIComponent(m[1]); } catch (e) { decoded = m[1]; }
        decoded = decoded.replace(/_MIDDLE_WEBP|_MIDDLE$/i, '');
        if (SAFE_IMAGE_KEY.test(decoded)) return decoded;
      }
      var m2 = s.match(/(?:^|\/)((?:v[23]|img)_[A-Za-z0-9_-]{4,})(?=[?#./]|$)/i);
      if (m2) {
        var k2 = m2[1].replace(/_MIDDLE_WEBP|_MIDDLE$/i, '');
        if (SAFE_IMAGE_KEY.test(k2)) return k2;
      }
      var m3 = s.match(/(?:^|\/)(emoji_[\w.-]+\.png)(?=[?#]|$)/i);
      if (m3 && SAFE_IMAGE_KEY.test(m3[1])) return m3[1];
      return '';
    }

    function importHtml(html) {
      var template = document.createElement('template');
      // Template contents are inert; never attach clipboard nodes to the page.
      if (!template.content) return [];
      template.innerHTML = html;
      return Array.from(template.content.querySelectorAll(IMPORT_ATTRS.map(function (a) { return '[' + a + ']'; }).join(',')))
        .map(function (el) {
          var key = IMPORT_ATTRS.map(function (a) { return (el.getAttribute(a) || '').trim(); }).find(function (v) {
            return INLINE_KEY.test(v) && !IMAGE_ASSET_KEY.test(v);
          });
          var img = el.tagName === 'IMG'
            ? el
            : (el.querySelector('img') || (el.parentElement && el.parentElement.querySelector('img')));
          var src = (img && img.getAttribute('src')) || '';
          var imageKey = extractImageKeyFromSrc(src);
          var label = el.getAttribute('title') || el.getAttribute('aria-label') || el.getAttribute('alt') ||
          (img && (img.getAttribute('title') || img.getAttribute('aria-label') || img.getAttribute('alt'))) || el.textContent;
          return { key: key, label: label, imageKey: imageKey };
        }).filter(function (it) { return it.key; });
    }

    function tableCells(line, delimiter) {
      if (delimiter === '|') return line.replace(/^\||\|$/g, '').split('|');
      var cells = [''];
      var quoted = false;
      for (var i = 0; i < line.length; i++) {
        var ch = line[i];
        var cell = cells.length - 1;
        if (ch === '"' && (quoted || !cells[cell].trim())) {
          if (quoted && line[i + 1] === '"') { cells[cell] += ch; i++; }
          else quoted = !quoted;
        } else if (ch === delimiter && !quoted) cells.push('');
        else cells[cell] += ch;
      }
      return cells;
    }

    function parseEmojiImportInput(text, html) {
      var result = { inlineItems: [], imageKeys: [], catalog: null };
      var byKey = new Map();
      var images = new Set();
      function record(key, label, imageKey, source) {
        key = String(key || '').trim();
        imageKey = String(imageKey || '').trim();
        if (IMAGE_ASSET_KEY.test(key)) { if (SAFE_IMAGE_KEY.test(key)) images.add(key); return; }
        if (!key) { if (SAFE_IMAGE_KEY.test(imageKey)) images.add(imageKey); return; }
        if (key.length > 128) return;
        var it = byKey.get(key);
        label = cleanLabel(label) || key;
        if (!it) {
          it = { key: key, label: label, imageKey: '' };
          byKey.set(key, it);
          result.inlineItems.push(it);
        }
        if (it.label === key) it.label = label;
        if (!it.imageKey && SAFE_IMAGE_KEY.test(imageKey)) it.imageKey = imageKey;
        if (source) {
          var url = resolvePackUrl(source.imageUrl);
          if (url) it.imageUrl = url;
          if (typeof source.addedAt === 'number') it.addedAt = source.addedAt;
        }
      }
      function add(it) { record(it.key || it.id || it.emojiKey, it.label || it.text, it.imageKey, it); }
      var raw = String(text || '').trim();
      var isHtml = /^</.test(raw);
      var fromHtml = (html || isHtml) && typeof document.createElement === 'function' ? importHtml(html || raw) : [];
      if (fromHtml.length) fromHtml.forEach(add);
      else if (!isHtml && /^[\[{]/.test(raw)) {
        var data;
        try { data = JSON.parse(raw); } catch (e) { return result; }
        result.catalog = normalizeRemoteCatalog(data);
        var rows = result.catalog ? result.catalog.items : (Array.isArray(data) ? data : data && data.items);
        if (Array.isArray(rows)) rows.forEach(function (it) { if (it && typeof it === 'object') add(it); });
        if (Array.isArray(data) && result.catalog) {
          var keysByGroup = new Map();
          result.catalog.items.forEach(function (item) {
            if (!keysByGroup.has(item.groupId)) keysByGroup.set(item.groupId, []);
            keysByGroup.get(item.groupId).push(item.key);
          });
          result.groups = result.catalog.groups.map(function (g) {
            return { id: g.id, name: g.name, keys: keysByGroup.get(g.id) };
          });
        } else if (!result.catalog && data && Array.isArray(data.groups) &&
          data.groups.every(function (group) { return group && Array.isArray(group.keys); })) {
          result.groups = normalizeFavoriteGroups(data.groups);
        }
      } else if (!isHtml) {
        var headers = {};
        var markdown = /^\s*\|?\s*:?-{3,}:?\s*\|\s*:?-{3,}:?[\s|:\-]*$/m.test(raw);
        raw.split(/\r?\n/).forEach(function (line) {
          line = line.trim();
          if (!line) return;
          var eq = line.match(/^([^\s,，;；=]+)=(.+)$/);
          var assignment = eq && eq[2].match(/^("(?:[^"\\]|\\.)*"|[^\s,，;；|]+)(?:\|([A-Za-z0-9_.-]{1,256}))?$/);
          if (assignment) {
            var label = assignment[1];
            if (label[0] === '"') { try { label = JSON.parse(label); } catch (e) {} }
            record(eq[1], label, assignment[2]);
            return;
          }
          var delimiter = line.includes('\t') ? '\t' : (markdown && line.includes('|')) || /^\|.*\|$/.test(line) ? '|' : line.includes(',') ? ',' : '';
          var cells = delimiter ? tableCells(line, delimiter).map(function (cell) { return cell.trim(); }) : [];
          if (cells.length && cells.every(function (cell) { return /^:?-{3,}:?$/.test(cell); })) return;
          var h = cells.map(function (cell) {
            if (/^(?:key|emojikey|表情键|表情key)$/i.test(cell)) return 'key';
            if (/^(?:label|name|名称|表情名称)$/i.test(cell)) return 'label';
            if (/^(?:imagekey|图片key|图片键)$/i.test(cell)) return 'image';
            return '';
          });
          if (h.filter(Boolean).length >= 2) { headers[delimiter] = h; return; }
          var image = cells.findIndex(function (cell) { return SAFE_IMAGE_KEY.test(cell) && IMAGE_ASSET_KEY.test(cell); });
          var keyIndices = cells.map(function (cell, i) { return TABLE_KEY.test(cell) && !IMAGE_ASSET_KEY.test(cell) ? i : -1; })
            .filter(function (i) { return i >= 0; });
          var header = headers[delimiter];
          var k = header && header.includes('key') ? header.indexOf('key') : keyIndices.find(function (i) { return /^\d{5,}$/.test(cells[i]); });
          if (k == null) k = keyIndices.find(function (i) { return /^[A-Z][A-Z0-9_-]*$/.test(cells[i]); });
          if (k == null) k = keyIndices[keyIndices.length - 1];
          var table = delimiter && (delimiter !== ',' || header || (cells.length === 3 && image >= 0 && cells.some(function (cell, i) {
            return i !== image && i !== k && (!TABLE_KEY.test(cell) || line.includes('"'));
          })) ||
            (cells.length === 2 && (line.includes('"') || (k != null && cells.some(function (cell, i) {
              return i !== k && i !== image && /[^\x00-\x7f]/.test(cell) && !cell.includes('=');
            })))));
          if (table) {
            if (header && header.includes('image')) image = header.indexOf('image');
            var l = header && header.includes('label') ? header.indexOf('label') : cells.findIndex(function (cell, i) {
              return cell && i !== k && i !== image;
            });
            record(keyIndices.includes(k) ? cells[k] : '', cells[l], cells[image]);
            return;
          }
          var parsed = parseKeysInput(line);
          parsed.entries.forEach(function (it) {
            var parts = it.label.split('|');
            record(it.key, parts[0], parts[1]);
          });
          parsed.imageKeys.forEach(function (imageKey) { record(imageKey); });
        });
      }
      result.imageKeys = Array.from(images);
      return result;
    }

    // ---------- State ----------
    var state = {
      favorites: [],
      groups: [],
      recent: [],
      remotePreview: true,
      settingsOpen: false,
      favoriteGroupId: '',
      allCatalogs: false,
      importGroupName: '',
      groupEdit: null,
      catalogs: [],
      localCatalogs: [],
      installedCatalogs: [],
      markets: [],
      activeMarket: '',
      marketForm: false,
      marketInput: '',
      marketMessage: '',
      marketPreview: null,
      marketQuery: '',
      importDraft: '',
      importHint: '',
      open: false,
      view: 'favorites',
      userSelectedTab: false,
      editing: false,
      addingOpen: false,
      query: '',
      activeCatalogId: '',
      activeGroupId: '',
      shownLimit: PAGE_SIZE,
      dark: false,
      lastPanel: null,
      lastEditor: null,
      lastPanelHooks: null,
      liveStampSeen: '',
      liveInFlight: false,
      liveApplied: false,
      lastLiveError: '',
      lastProbeError: '',
    };

    // ---------- Market persistence, SDK permission probe, and lazy fetch ----------
    var EMOJI_PROBE_CMD = '4140|im.v1.GetEmojisRequest|im.v1.GetEmojisResponse|1|GET_EMOJIS';
    var REGISTRY_CACHE_TTL_MS = 10 * 60 * 1000;
    var probeCache = Object.create(null);
    var probePending = new Set();
    var backfillAttempted = new Set();
    var backfillPending = new Set();
    var configuredMarkets = [];
    var subscriptions = [];
    var registries = new Map();
    var registryRequests = new Map();
    var packRequests = new Map();
    var memoryCache = new Map();
    var dbPromise;
    var installedReady;
    var installedWrites = Promise.resolve();
    var marketBusy = false;
    var installing = new Set();

    function readStorage(key) {
      try { return JSON.parse(window.localStorage.getItem(key)); } catch (e) { return null; }
    }

    function writeStorage(key, value) {
      try { window.localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
    }

    function marketDatabase() {
      if (!dbPromise) dbPromise = new Promise(function (resolve) {
        try {
          var request = window.indexedDB.open(MARKET_CACHE_NAME, 1);
          var blocked = false;
          request.onupgradeneeded = function () {
            request.result.createObjectStore('packs');
            request.result.createObjectStore('installed');
          };
          request.onsuccess = function () {
            var db = request.result;
            if (blocked) db.close();
            else {
              db.onversionchange = function () { db.close(); dbPromise = null; };
              resolve(db);
            }
          };
          request.onerror = function () { resolve(null); };
          request.onblocked = function () { blocked = true; resolve(null); };
        } catch (e) { resolve(null); }
      });
      return dbPromise;
    }

    async function marketStorage(store, key, value) {
      var write = arguments.length === 3;
      var fallbackKey = MARKET_CACHE_NAME + ':' + store + ':' + key;
      if (memoryCache.has(fallbackKey) && !write) return memoryCache.get(fallbackKey);
      var fallback = write ? null : readStorage(fallbackKey);
      if (fallback != null) return fallback;
      var db = await marketDatabase();
      if (db) {
        try {
          var found = await new Promise(function (resolve, reject) {
            var tx = db.transaction(store, write ? 'readwrite' : 'readonly');
            var objectStore = tx.objectStore(store);
            var request = write ? objectStore.put(value, key) : objectStore.get(key);
            tx.onabort = tx.onerror = function () { reject(tx.error); };
            tx.oncomplete = function () { resolve(request.result); };
          });
          if (write || found !== undefined) {
            if (write) {
              memoryCache.delete(fallbackKey);
              try { window.localStorage.removeItem(fallbackKey); } catch (e) {}
            }
            return write ? value : found;
          }
        } catch (e) {}
      }
      if (!write) return null;
      memoryCache.set(fallbackKey, value);
      writeStorage(fallbackKey, value);
      return value;
    }

    function mergeInstalledCatalogs() {
      var catalogs = new Map();
      state.localCatalogs.concat(state.installedCatalogs).forEach(function (cat) {
        if (!catalogs.has(cat.id)) catalogs.set(cat.id, cat);
      });
      if (state.view === 'catalog' && !catalogs.has(state.activeCatalogId)) state.activeGroupId = '';
      state.catalogs = Array.from(catalogs.values());
      syncDebugHandle();
    }

    function setInstalledCatalog(id, cat, marketInstalled) {
      var operation = installedWrites.then(async function () {
        await installedReady;
        var next = state.installedCatalogs.filter(function (it) { return it.id !== id; });
        if (cat) next.push(Object.assign({}, cat, { _marketInstalled: marketInstalled }));
        await marketStorage('installed', 'catalogs', next);
        state.installedCatalogs = next;
        mergeInstalledCatalogs();
        if (state.open && state.view !== 'favorites') renderPanel();
      });
      installedWrites = operation.catch(function () {});
      return operation;
    }

    function syncMarketSources() {
      var sources = new Map([[BUILTIN_MARKET.url, BUILTIN_MARKET]]);
      configuredMarkets.concat(subscriptions).forEach(function (entry) {
        var url = entry && resolvePackUrl(entry.url);
        if (!url || url === BUILTIN_MARKET.url) return;
        if (entry.removed) sources.delete(url);
        else sources.set(url, { url: url, name: cleanLabel(entry.name) || (sources.get(url) || {}).name || '' });
      });
      state.markets = Array.from(sources.values());
      if (!sources.has(state.activeMarket)) state.activeMarket = '';
      if (state.open && state.view === 'market') refreshMarkets(false);
    }

    async function fetchMarketJson(url, force) {
      if (!resolvePackUrl(url)) throw new Error('仅支持 HTTPS 链接');
      var response;
      try {
        response = await fetch(url, { cache: force ? 'reload' : 'default', credentials: 'omit',
          redirect: 'follow', referrerPolicy: 'no-referrer' });
      } catch (e) { throw new Error('请求失败，请检查网络或跨域 (CORS)'); }
      if (response.url && !resolvePackUrl(response.url)) throw new Error('仅支持 HTTPS 链接');
      if (!response.ok) throw new Error('请求失败 (HTTP ' + response.status + ')');
      var text = await response.text();
      try { return { data: JSON.parse(text), url: response.url || url }; }
      catch (e) { throw new Error('链接没有返回有效 JSON'); }
    }

    async function fetchRegistry(source, force) {
      var urls = [source.url, source.fallbackUrl].filter(Boolean);
      var lastError;
      for (var i = 0; i < urls.length; i++) {
        try {
          var response = await fetchMarketJson(urls[i], force);
          var registry = parseMarketRegistry(response.data, response.url);
          if (!registry) throw new Error('JSON 不是有效的市场索引或词库');
          registry.fetchedAt = Date.now();
          await marketStorage('packs', 'registry:' + source.url, registry);
          return registry;
        } catch (e) { lastError = e; }
      }
      throw lastError;
    }

    function renderMarketIfOpen() {
      if (state.open && state.view === 'market') renderPanel();
    }

    function getSdkCall() {
      try {
        var api = window.LarkAPI;
        if (api && api.transport && typeof api.transport.callSdkApi === 'function') {
          return api.transport.callSdkApi.bind(api.transport);
        }
      } catch (e) {}
      return null;
    }

    function collectProbeKeys(registry) {
      var out = [];
      if (!registry || !Array.isArray(registry.packs)) return out;
      registry.packs.forEach(function (pack) {
        if (pack && pack.scope === 'tenant' && Array.isArray(pack.probeKeys)) {
          pack.probeKeys.forEach(function (k) {
            if (k && probeCache[k] === undefined && !probePending.has(k) && out.indexOf(k) === -1) out.push(k);
          });
        }
      });
      return out;
    }

    function probeEmojiKeys(keys) {
      var batch = (keys || []).filter(function (k) {
        return k && probeCache[k] === undefined && !probePending.has(k);
      });
      if (!batch.length) return Promise.resolve();
      var callSdk = getSdkCall();
      if (!callSdk) {
        batch.forEach(function (k) { probeCache[k] = false; });
        return Promise.resolve();
      }
      batch.forEach(function (k) { probePending.add(k); });
      return Promise.resolve().then(function () {
        return callSdk(EMOJI_PROBE_CMD, { triggerKeys: batch }, { parentContextId: '', collectTrace: false });
      }).then(function (res) {
        var payload = (res && res.data && typeof res.data === 'object') ? res.data : res;
        var emojisMap = (payload && (payload.emojis || payload.emojiResources)) || {};
        batch.forEach(function (k) {
          var entry = emojisMap && Object.prototype.hasOwnProperty.call(emojisMap, k) ? emojisMap[k] : null;
          probeCache[k] = Boolean(entry && typeof entry === 'object' && !entry.isDeleted &&
            (entry.imageKey || entry.text || Object.keys(entry).length > 0));
        });
        state.lastProbeError = '';
      }).catch(function (err) {
        state.lastProbeError = err && err.message ? err.message : String(err || 'probe failed');
      }).finally(function () {
        batch.forEach(function (k) { probePending.delete(k); });
        syncDebugHandle();
        renderMarketIfOpen();
      });
    }

    function isPackPermitted(pack) {
      if (!pack || pack.scope !== 'tenant' || !Array.isArray(pack.probeKeys) || !pack.probeKeys.length) return true;
      return pack.probeKeys.some(function (k) { return probeCache[k] === true; });
    }

    function findImageKeyInCatalogs(key) {
      for (var i = 0; i < state.catalogs.length; i++) {
        var cat = state.catalogs[i];
        if (!cat || cat.kind !== 'inline' || !Array.isArray(cat.items)) continue;
        for (var j = 0; j < cat.items.length; j++) {
          if (cat.items[j].key === key && cat.items[j].imageKey) return cat.items[j].imageKey;
        }
      }
      return '';
    }

    function backfillFavoritesMetadata(onlyKeys) {
      var filterSet = Array.isArray(onlyKeys) ? new Set(onlyKeys) : null;
      var syncChanged = false;
      var needSdk = [];
      for (var i = 0; i < state.favorites.length; i++) {
        var fav = state.favorites[i];
        if (!fav || !fav.key) continue;
        if (filterSet && !filterSet.has(fav.key)) continue;
        if (fav.imageKey || fav.imageUrl) continue;
        var localKey = findImageKeyInCatalogs(fav.key);
        if (localKey && SAFE_IMAGE_KEY.test(localKey)) {
          fav.imageKey = localKey;
          syncChanged = true;
          continue;
        }
        if (!backfillAttempted.has(fav.key) && !backfillPending.has(fav.key) && needSdk.indexOf(fav.key) === -1) {
          needSdk.push(fav.key);
        }
      }
      if (syncChanged) {
        saveFavoritesToStorage();
        syncDebugHandle();
        if (state.open && state.view === 'favorites') renderPanel();
      }
      if (!needSdk.length) return Promise.resolve();
      var callSdk = getSdkCall();
      if (!callSdk) return Promise.resolve();
      needSdk.forEach(function (k) { backfillPending.add(k); });
      return Promise.resolve().then(function () {
        return callSdk(EMOJI_PROBE_CMD, { triggerKeys: needSdk }, { parentContextId: '', collectTrace: false });
      }).then(function (res) {
        var payload = (res && res.data && typeof res.data === 'object') ? res.data : res;
        var emojisMap = (payload && (payload.emojis || payload.emojiResources)) || {};
        var byEntryKey = Object.create(null);
        var byLowerKey = Object.create(null);
        Object.keys(emojisMap).forEach(function (ek) {
          var val = emojisMap[ek];
          if (val && typeof val === 'object') {
            byLowerKey[ek.toLowerCase()] = val;
            if (val.key) {
              byEntryKey[val.key] = val;
              byLowerKey[String(val.key).toLowerCase()] = val;
            }
          }
        });
        var changed = false;
        needSdk.forEach(function (k) {
          backfillAttempted.add(k);
          var entry = Object.prototype.hasOwnProperty.call(emojisMap, k)
            ? emojisMap[k]
            : (byEntryKey[k] || byLowerKey[k.toLowerCase()]);
          if (!entry || typeof entry !== 'object' || entry.isDeleted) return;
          var imgKey = String(entry.imageKey || entry.image_key || '').trim();
          var label = cleanLabel(entry.text || entry.i18nText || '');
          for (var f = 0; f < state.favorites.length; f++) {
            var item = state.favorites[f];
            if (item.key !== k) continue;
            if (!item.imageKey && imgKey && SAFE_IMAGE_KEY.test(imgKey)) {
              item.imageKey = imgKey;
              changed = true;
            }
            if ((!item.label || item.label === item.key) && label) {
              item.label = label;
              changed = true;
            }
          }
        });
        if (changed) {
          saveFavoritesToStorage();
          syncDebugHandle();
          if (state.open && state.view === 'favorites') {
            if (panelComposing) pendingRender = true;
            else renderPanel();
          }
        }
      }).catch(function () {
        // Transient SDK error: keep keys eligible for retry on next panel open
      }).finally(function () {
        needSdk.forEach(function (k) { backfillPending.delete(k); });
      });
    }

    function refreshMarkets(force) {
      if (force) {
        Object.keys(probeCache).forEach(function (k) { delete probeCache[k]; });
      }
      state.markets.forEach(function (source) {
        if ((!force && registries.has(source.url)) || registryRequests.has(source.url)) {
          var existing = registries.get(source.url);
          if (existing && existing.registry) probeEmojiKeys(collectProbeKeys(existing.registry));
          return;
        }
        var cacheKey = 'registry:' + source.url;
        var request = (async function () {
          var cached = null;
          try {
            cached = !force ? await marketStorage('packs', cacheKey) : null;
            if (cached) {
              registries.set(source.url, { registry: cached });
              probeEmojiKeys(collectProbeKeys(cached));
              renderMarketIfOpen();
              var freshEnough = typeof cached.fetchedAt === 'number' && (Date.now() - cached.fetchedAt) < REGISTRY_CACHE_TTL_MS;
              if (freshEnough) return;
            }
            var live = await fetchRegistry(source, force);
            registries.set(source.url, { registry: live });
            probeEmojiKeys(collectProbeKeys(live));
          } catch (e) {
            var previous = registries.get(source.url);
            var registry = (previous && previous.registry) || cached || await marketStorage('packs', cacheKey);
            registries.set(source.url, { registry: registry, error: cached ? '' : e.message });
            if (registry) probeEmojiKeys(collectProbeKeys(registry));
          }
        })();
        registryRequests.set(source.url, request);
        request.finally(function () {
          registryRequests.delete(source.url);
          renderMarketIfOpen();
        });
      });
    }

    async function loadMarketPack(pack) {
      if (pack.catalog) return pack.catalog;
      var key = 'pack:' + JSON.stringify([pack.packUrl, pack.id, pack.kind, pack.version]);
      if (!packRequests.has(key)) {
        var request = (async function () {
          var cached = await marketStorage('packs', key);
          if (cached) return cached;
          var data = await fetchMarketJson(pack.packUrl, true);
          var cat = normalizeRemoteCatalog(data.data, data.url);
          if (!cat || cat.kind !== pack.kind || (!Array.isArray(data.data.emojiData) && cat.id !== pack.id)) {
            throw new Error('词库内容与市场索引不匹配');
          }
          cat.id = pack.id;
          return marketStorage('packs', key, cat);
        })();
        packRequests.set(key, request);
      }
      try { return await packRequests.get(key); }
      finally { packRequests.delete(key); }
    }

    function loadFavoritesFromStorage() {
      try {
        var raw = window.localStorage.getItem(FAV_LS_KEY);
        if (!raw) return [];
        var parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return mergeFavorites([], parsed).items;
      } catch (e) {
        return [];
      }
    }

    function saveFavoritesToStorage(favorites) {
      return writeStorage(FAV_LS_KEY, favorites || state.favorites);
    }

    function favoriteKeySet() {
      var set = Object.create(null);
      for (var i = 0; i < state.favorites.length; i++) set[state.favorites[i].key] = true;
      return set;
    }

    function saveGroupsToStorage(groups) {
      return writeStorage(GROUPS_LS_KEY, groups);
    }

    function commitGroups(groups, favorites) {
      var previous;
      var saved = false;
      try {
        if (favorites) previous = window.localStorage.getItem(GROUPS_LS_KEY);
        saved = saveGroupsToStorage(groups);
      } catch (e) {}
      if (saved && favorites && !saveFavoritesToStorage(favorites)) {
        saved = false;
        try {
          // Undo the first write if the companion favorites write fails.
          if (previous == null) window.localStorage.removeItem(GROUPS_LS_KEY);
          else window.localStorage.setItem(GROUPS_LS_KEY, previous);
        } catch (e) {}
      }
      if (!saved) {
        showToast('保存分组失败，请检查本地存储空间');
        return false;
      }
      state.groups = groups;
      if (favorites) state.favorites = favorites;
      return true;
    }

    function removeFavorite(key) {
      var favorites = state.favorites.filter(function (it) { return it.key !== key; });
      if (state.groups.some(function (group) { return group.keys.includes(key); })) {
        var groups = state.groups.map(function (group) {
          return { id: group.id, name: group.name, keys: group.keys.filter(function (k) { return k !== key; }) };
        });
        return commitGroups(groups, favorites);
      }
      if (!saveFavoritesToStorage(favorites)) {
        showToast('保存收藏失败，请检查本地存储空间');
        return false;
      }
      state.favorites = favorites;
      return true;
    }

    function toggleFavorite(item) {
      var starred = state.favorites.some(function (it) { return it.key === item.key; });
      if (starred) {
        if (!removeFavorite(item.key)) return;
      } else {
        var nextFavorites = mergeFavorites(state.favorites, [item]).items;
        if (!saveFavoritesToStorage(nextFavorites)) {
          showToast('保存收藏失败，请检查本地存储空间');
          return;
        }
        state.favorites = nextFavorites;
        backfillFavoritesMetadata([item.key]);
      }
      showToast((starred ? '已取消收藏「' : '已收藏「') + item.label + '」');
      renderPanel();
    }

    function normalizeRecent(item) {
      var recent = normalizeFavorite(item);
      if (recent) recent.groupName = cleanLabel(item.groupName);
      return recent;
    }

    function recordRecent(item) {
      var recent = normalizeRecent(item);
      if (!recent) return true;
      state.recent = [recent].concat(state.recent.filter(function (it) { return it.key !== recent.key; })).slice(0, RECENT_LIMIT);
      writeStorage(RECENT_LS_KEY, state.recent);
      if (state.open && state.view === 'recent') renderPanel();
      return true;
    }

    // ---------- Styles ----------
    var CSS = [
      '#' + PORTAL_ID + '{',
      '  --lie-bg:#ffffff;',
      '  --lie-surface:#f5f6f7;',
      '  --lie-border:rgba(31,35,41,0.12);',
      '  --lie-divider:rgba(31,35,41,0.08);',
      '  --lie-text:#1f2329;',
      '  --lie-muted:#646a73;',
      '  --lie-placeholder:#8f959e;',
      '  --lie-hover:rgba(31,35,41,0.07);',
      '  --lie-pressed:rgba(31,35,41,0.12);',
      '  --lie-selected:rgba(51,112,255,0.12);',
      '  --lie-primary:#3370ff;',
      '  --lie-primary-fg:#ffffff;',
      '  --lie-yellow:#f5a623;',
      '  --lie-green:#2ea121;',
      '  --lie-danger:#d93025;',
      '  --lie-shadow:0 8px 28px rgba(31,35,41,0.16),0 0 1px rgba(31,35,41,0.12);',
      '  --lie-quick-shadow:0 2px 8px rgba(31,35,41,0.16),0 0 1px rgba(31,35,41,0.12);',
      '  position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;',
      '  font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB",sans-serif;',
      '  color:var(--lie-text);',
      '}',
      '#' + PORTAL_ID + '[data-theme="dark"]{',
      '  --lie-bg:#242529;',
      '  --lie-surface:#2e3036;',
      '  --lie-border:rgba(255,255,255,0.12);',
      '  --lie-divider:rgba(255,255,255,0.08);',
      '  --lie-text:#ebebec;',
      '  --lie-muted:#a6a8ad;',
      '  --lie-placeholder:#757880;',
      '  --lie-hover:rgba(255,255,255,0.09);',
      '  --lie-pressed:rgba(255,255,255,0.14);',
      '  --lie-selected:rgba(110,160,255,0.22);',
      '  --lie-primary:#6ea0ff;',
      '  --lie-primary-fg:#ffffff;',
      '  --lie-yellow:#ffc60a;',
      '  --lie-green:#36b34a;',
      '  --lie-danger:#ff7b72;',
      '  --lie-shadow:0 10px 32px rgba(0,0,0,0.46),0 0 1px rgba(255,255,255,0.14);',
      '  --lie-quick-shadow:0 2px 8px rgba(0,0,0,0.5),0 0 1px rgba(255,255,255,0.14);',
      '}',
      '#' + PORTAL_ID + ' *{box-sizing:border-box;}',
      '#' + PORTAL_ID + ' .lie-fab{',
      '  position:fixed;display:none;align-items:center;gap:5px;height:28px;padding:0 10px;',
      '  border-radius:999px;border:1px solid var(--lie-border);background:var(--lie-bg);',
      '  color:var(--lie-text);font-size:12px;font-weight:500;cursor:pointer;pointer-events:auto;',
      '  box-shadow:var(--lie-shadow);transition:transform .12s,background-color .15s;',
      '}',
      '#' + PORTAL_ID + ' .lie-fab.lie-show{display:inline-flex;}',
      '#' + PORTAL_ID + ' .lie-fab:hover{background:var(--lie-surface);transform:translateY(-1px);}',
      '#' + PORTAL_ID + ' .lie-fab-star{color:var(--lie-yellow);font-size:13px;line-height:1;}',
      '#' + PORTAL_ID + ' .lie-panel{',
      '  position:fixed;display:none;flex-direction:column;border-radius:10px;',
      '  background:var(--lie-bg);border:1px solid var(--lie-border);box-shadow:var(--lie-shadow);',
      '  overflow:hidden;pointer-events:auto;color:var(--lie-text);',
      '}',
      '#' + PORTAL_ID + ' .lie-panel.lie-open{display:flex;}',
      '#' + PORTAL_ID + ' .lie-topbar{',
      '  display:flex;align-items:center;justify-content:space-between;gap:2px;',
      '  padding:8px 6px 6px;border-bottom:1px solid var(--lie-divider);flex:0 0 auto;',
      '}',
      '#' + PORTAL_ID + ' .lie-tabs{display:flex;align-items:center;gap:2px;min-width:0;overflow-x:auto;scrollbar-width:none;}',
      '#' + PORTAL_ID + ' .lie-tabs::-webkit-scrollbar,#' + PORTAL_ID + ' .lie-shortcuts::-webkit-scrollbar{display:none;}',
      '#' + PORTAL_ID + ' .lie-tab{',
      '  display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 5px;border:0;flex:none;',
      '  border-radius:6px;background:transparent;color:var(--lie-muted);font-size:12px;',
      '  cursor:pointer;white-space:nowrap;',
      '}',
      '#' + PORTAL_ID + ' .lie-tab:hover{background:var(--lie-hover);color:var(--lie-text);}',
      '#' + PORTAL_ID + ' .lie-tab[data-active="true"]{background:var(--lie-selected);color:var(--lie-primary);font-weight:500;}',
      '#' + PORTAL_ID + ' .lie-actions{display:flex;align-items:center;gap:2px;flex:0 0 auto;}',
      '#' + PORTAL_ID + ' .lie-btn{',
      '  display:inline-flex;align-items:center;justify-content:center;gap:3px;height:24px;',
      '  padding:0 7px;border:0;border-radius:5px;background:transparent;color:var(--lie-muted);',
      '  font-size:12px;cursor:pointer;white-space:nowrap;',
      '}',
      '#' + PORTAL_ID + ' .lie-btn:hover{background:var(--lie-hover);color:var(--lie-text);}',
      '#' + PORTAL_ID + ' .lie-btn[data-done="true"]{color:var(--lie-primary);font-weight:500;}',
      '#' + PORTAL_ID + ' .lie-settings{display:flex;align-items:center;justify-content:space-between;gap:4px;padding:4px 12px;font-size:11px;background:var(--lie-surface);}',
      '#' + PORTAL_ID + ' .lie-settings[hidden]{display:none;}',
      '#' + PORTAL_ID + ' .lie-shortcuts{padding:5px 8px;border-top:1px solid var(--lie-divider);font-size:10px;color:var(--lie-muted);white-space:nowrap;overflow-x:auto;scrollbar-width:none;flex:none;}',
      '#' + PORTAL_ID + ' .lie-search-wrap{padding:6px 12px 4px;flex:0 0 auto;}',
      '#' + PORTAL_ID + ' .lie-search{',
      '  width:100%;height:30px;padding:0 10px;border-radius:6px;border:1px solid var(--lie-border);',
      '  background:var(--lie-surface);color:var(--lie-text);font-size:12px;outline:none;',
      '}',
      '#' + PORTAL_ID + ' .lie-search:focus{border-color:var(--lie-primary);}',
      '#' + PORTAL_ID + ' .lie-search::placeholder{color:var(--lie-placeholder);}',
      '#' + PORTAL_ID + ' .lie-add-form{',
      '  display:flex;align-items:center;gap:6px;padding:4px 12px 6px;flex:0 0 auto;',
      '}',
      '#' + PORTAL_ID + ' .lie-add-input{',
      '  flex:1;min-width:0;height:28px;padding:0 8px;border-radius:6px;border:1px solid var(--lie-border);',
      '  background:transparent;color:var(--lie-text);font-size:12px;outline:none;',
      '}',
      '#' + PORTAL_ID + ' .lie-add-input:focus{border-color:var(--lie-primary);}',
      '#' + PORTAL_ID + ' textarea.lie-add-input{min-height:98px;line-height:1.5;resize:vertical;padding:7px 9px;}',
      '#' + PORTAL_ID + ' .lie-import-form{flex-direction:column;align-items:stretch;}',
      '#' + PORTAL_ID + ' .lie-import-form .lie-add-input{flex:none;}',
      '#' + PORTAL_ID + ' .lie-import-form .lie-actions{justify-content:flex-end;}',
      '#' + PORTAL_ID + ' .lie-hint.lie-import-hint{padding:2px 12px 6px;white-space:normal;color:var(--lie-green);}',
      '#' + PORTAL_ID + ' .lie-hint.lie-error{color:var(--lie-danger);white-space:normal;padding:4px 4px 6px;}',
      '#' + PORTAL_ID + ' .lie-add-submit{',
      '  height:28px;padding:0 10px;border:0;border-radius:6px;background:var(--lie-primary);',
      '  color:var(--lie-primary-fg);font-size:12px;cursor:pointer;flex:0 0 auto;',
      '}',
      '#' + PORTAL_ID + ' .lie-sources{',
      '  display:flex;align-items:center;gap:4px;padding:4px 12px 4px;overflow-x:auto;',
      '  scrollbar-width:none;flex:0 0 auto;',
      '}',
      '#' + PORTAL_ID + ' .lie-sources::-webkit-scrollbar{display:none;}',
      '#' + PORTAL_ID + ' .lie-source{',
      '  display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border:0;',
      '  border-radius:6px;background:transparent;color:var(--lie-muted);font-size:12px;',
      '  cursor:pointer;white-space:nowrap;flex:0 0 auto;',
      '}',
      '#' + PORTAL_ID + ' .lie-source:hover{background:var(--lie-hover);color:var(--lie-text);}',
      '#' + PORTAL_ID + ' .lie-source[data-active="true"]{background:var(--lie-selected);color:var(--lie-primary);font-weight:500;}',
      '#' + PORTAL_ID + ' .lie-source-count{font-size:11px;opacity:.88;}',
      '#' + PORTAL_ID + ' .lie-groups{',
      '  display:flex;align-items:center;gap:4px;margin:0 12px;padding:2px 0 6px;overflow-x:auto;',
      '  border-bottom:1px solid var(--lie-divider);scrollbar-width:none;flex:0 0 auto;',
      '}',
      '#' + PORTAL_ID + ' .lie-groups::-webkit-scrollbar{display:none;}',
      '#' + PORTAL_ID + ' .lie-groups[data-fade="right"]{-webkit-mask-image:linear-gradient(to right,#000 0,#000 calc(100% - 22px),transparent 100%);mask-image:linear-gradient(to right,#000 0,#000 calc(100% - 22px),transparent 100%);}',
      '#' + PORTAL_ID + ' .lie-groups[data-fade="left"]{-webkit-mask-image:linear-gradient(to right,transparent 0,#000 22px,#000 100%);mask-image:linear-gradient(to right,transparent 0,#000 22px,#000 100%);}',
      '#' + PORTAL_ID + ' .lie-groups[data-fade="both"]{-webkit-mask-image:linear-gradient(to right,transparent 0,#000 20px,#000 calc(100% - 20px),transparent 100%);mask-image:linear-gradient(to right,transparent 0,#000 20px,#000 calc(100% - 20px),transparent 100%);}',
      '#' + PORTAL_ID + ' .lie-group{',
      '  height:22px;line-height:22px;padding:0 8px;border:0;border-radius:999px;background:transparent;max-width:75%;overflow:hidden;text-overflow:ellipsis;',
      '  color:var(--lie-muted);font-size:11px;cursor:pointer;white-space:nowrap;flex:0 0 auto;',
      '}',
      '#' + PORTAL_ID + ' .lie-group:hover{background:var(--lie-hover);color:var(--lie-text);}',
      '#' + PORTAL_ID + ' .lie-group[data-active="true"]{background:var(--lie-selected);color:var(--lie-primary);font-weight:500;}',
      '#' + PORTAL_ID + ' .lie-group img{width:15px;height:15px;object-fit:contain;vertical-align:middle;margin-right:4px;}',
      '#' + PORTAL_ID + ' .lie-meta{',
      '  display:flex;align-items:center;justify-content:space-between;gap:8px;',
      '  padding:4px 12px 2px;flex:0 0 auto;',
      '}',
      '#' + PORTAL_ID + ' .lie-hint{font-size:11px;color:var(--lie-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '#' + PORTAL_ID + ' .lie-batch{',
      '  height:20px;padding:0 6px;border:0;border-radius:4px;background:transparent;',
      '  color:var(--lie-primary);font-size:11px;cursor:pointer;white-space:nowrap;flex:0 0 auto;',
      '}',
      '#' + PORTAL_ID + ' .lie-batch:hover{background:var(--lie-hover);}',
      '#' + PORTAL_ID + ' .lie-scroll{flex:1;min-height:0;overflow-y:auto;padding:4px 12px 14px;}',
      '#' + PORTAL_ID + ' .lie-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px;align-content:start;}',
      '#' + PORTAL_ID + ' .lie-grid--stickers{grid-template-columns:repeat(4,minmax(0,1fr));}',
      '#' + PORTAL_ID + ' .lie-cell{position:relative;display:flex;min-width:0;}',
      '#' + PORTAL_ID + ' .lie-cell[data-focused="true"]{border-radius:8px;outline:2px solid var(--lie-primary);outline-offset:-2px;background:var(--lie-selected);}',
      '#' + PORTAL_ID + ' .lie-membership{position:absolute;bottom:0;left:0;width:100%;height:20px;border:1px solid var(--lie-border);background:var(--lie-bg);color:var(--lie-text);font-size:10px;}',
      '#' + PORTAL_ID + ' .lie-pick{',
      '  width:100%;height:68px;padding:8px 5px 4px;border:0;border-radius:8px;background:transparent;',
      '  color:var(--lie-text);cursor:pointer;display:flex;flex-direction:column;align-items:center;',
      '  justify-content:center;gap:4px;min-width:0;transition:background-color .15s,transform .12s;',
      '}',
      '#' + PORTAL_ID + ' .lie-pick:hover{background:var(--lie-hover);}',
      '#' + PORTAL_ID + ' .lie-pick:hover .lie-media img{transform:scale(1.08);}',
      '#' + PORTAL_ID + ' .lie-pick:active{transform:scale(.95);}',
      '#' + PORTAL_ID + ' .lie-media{width:100%;height:34px;padding:0 2px;display:flex;align-items:center;justify-content:center;}',
      '#' + PORTAL_ID + ' .lie-media img{max-height:34px;height:auto;width:auto;max-width:100%;object-fit:contain;transition:transform .18s;pointer-events:none;}',
      '#' + PORTAL_ID + ' .lie-fallback[data-failed="true"]{outline:1px dashed var(--lie-muted);outline-offset:-1px;}',
      '#' + PORTAL_ID + ' .lie-fallback{font-size:12px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '#' + PORTAL_ID + ' .lie-label{font-size:11px;line-height:14px;color:var(--lie-muted);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '#' + PORTAL_ID + ' .lie-remove{',
      '  position:absolute;top:2px;right:2px;width:17px;height:17px;border:0;border-radius:50%;',
      '  background:rgba(31,35,41,0.78);color:#fff;font-size:11px;line-height:1;cursor:pointer;',
      '  display:flex;align-items:center;justify-content:center;padding:0;',
      '}',
      '#' + PORTAL_ID + ' .lie-star{',
      '  position:absolute;top:2px;right:2px;width:17px;height:17px;border-radius:50%;',
      '  border:1px solid var(--lie-border);background:var(--lie-bg);color:var(--lie-muted);',
      '  font-size:11px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;',
      '  padding:0;opacity:0;transition:opacity .14s,color .14s;',
      '}',
      '#' + PORTAL_ID + ' .lie-star[data-starred="true"]{color:var(--lie-yellow);opacity:1;}',
      '#' + PORTAL_ID + ' .lie-cell:hover .lie-star,#' + PORTAL_ID + ' .lie-star:focus-visible{opacity:1;}',
      '#' + PORTAL_ID + ' .lie-star:hover{color:var(--lie-yellow);}',
      '#' + PORTAL_ID + ' .lie-sticker{',
      '  width:100%;height:82px;padding:6px 4px 4px;border:0;border-radius:8px;background:transparent;',
      '  color:var(--lie-text);cursor:pointer;display:flex;flex-direction:column;align-items:center;',
      '  justify-content:center;gap:4px;min-width:0;transition:background-color .15s,transform .12s;',
      '}',
      '#' + PORTAL_ID + ' .lie-sticker:hover{background:var(--lie-hover);}',
      '#' + PORTAL_ID + ' .lie-sticker:hover img{transform:scale(1.08);}',
      '#' + PORTAL_ID + ' .lie-sticker-media{width:100%;height:50px;padding:0 2px;display:flex;align-items:center;justify-content:center;}',
      '#' + PORTAL_ID + ' .lie-sticker-media img{height:50px;width:auto;max-width:100%;object-fit:contain;transition:transform .18s;pointer-events:none;}',
      '#' + PORTAL_ID + ' .lie-more-wrap{display:flex;justify-content:center;padding:10px 0 2px;}',
      '#' + PORTAL_ID + ' .lie-more{',
      '  height:28px;padding:0 14px;border:0;border-radius:6px;background:var(--lie-hover);',
      '  color:var(--lie-text);font-size:12px;cursor:pointer;',
      '}',
      '#' + PORTAL_ID + ' .lie-more:hover{background:var(--lie-pressed);}',
      '#' + PORTAL_ID + ' .lie-empty{',
      '  display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;',
      '  padding:36px 16px;text-align:center;color:var(--lie-muted);font-size:12px;flex:1;',
      '}',
      '#' + PORTAL_ID + ' .lie-market-tools{display:flex;align-items:center;gap:4px;padding:4px 12px;flex:0 0 auto;}',
      '#' + PORTAL_ID + ' .lie-market-tools .lie-hint{flex:1;}',
      '#' + PORTAL_ID + ' .lie-market-source{display:inline-flex;align-items:center;gap:0;flex:0 0 auto;background:var(--lie-surface);border-radius:6px;padding-right:2px;}',
      '#' + PORTAL_ID + ' .lie-market-source[data-active="true"]{background:var(--lie-selected);color:var(--lie-primary);}',
      '#' + PORTAL_ID + ' .lie-market-source .lie-source{background:transparent;}',
      '#' + PORTAL_ID + ' .lie-market-source .lie-btn{height:22px;padding:0 4px;display:inline-flex;align-items:center;justify-content:center;}',
      '#' + PORTAL_ID + ' .lie-market-source[data-active="true"] .lie-btn{color:var(--lie-primary);}',
      '#' + PORTAL_ID + ' .lie-sources>.lie-source:not([data-active="true"]){background:var(--lie-surface);}',
      '#' + PORTAL_ID + ' .lie-pack{display:flex;align-items:center;gap:8px;padding:8px 4px;border-bottom:1px solid var(--lie-divider);cursor:pointer;}',
      '#' + PORTAL_ID + ' .lie-pack:hover{background:var(--lie-hover);}',
      '#' + PORTAL_ID + ' .lie-pack-cover{width:36px;height:36px;flex:0 0 36px;border-radius:8px;object-fit:cover;background:var(--lie-surface);display:grid;place-items:center;color:var(--lie-primary);}',
      '#' + PORTAL_ID + ' .lie-pack-info{flex:1;min-width:0;font-size:12px;}',
      '#' + PORTAL_ID + ' .lie-pack-title,#' + PORTAL_ID + ' .lie-pack-info .lie-hint{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '#' + PORTAL_ID + ' .lie-pack-badge{display:inline-block;padding:0 4px;border-radius:4px;background:var(--lie-surface);color:var(--lie-muted);font-size:10px;margin:2px 4px 1px 0;}',
      '#' + PORTAL_ID + ' .lie-pack .lie-actions{gap:0;}',
      '#' + PORTAL_ID + ' .lie-toast{',
      '  position:fixed;left:50%;bottom:24px;transform:translateX(-50%);padding:6px 14px;',
      '  border-radius:8px;background:rgba(31,35,41,0.92);color:#fff;font-size:12px;',
      '  box-shadow:0 4px 16px rgba(0,0,0,0.28);pointer-events:none;opacity:0;transition:opacity .18s;',
      '}',
      '#' + PORTAL_ID + ' .lie-toast.lie-show{opacity:1;}',
      '#' + PORTAL_ID + ' .lie-quick-save{',
      '  position:fixed;display:none;align-items:center;gap:4px;height:30px;padding:0 12px;',
      '  border-radius:8px;border:1px solid var(--lie-border);background:var(--lie-bg);',
      '  color:var(--lie-text);font-size:12px;cursor:pointer;pointer-events:auto;',
      '  box-shadow:var(--lie-quick-shadow);max-width:220px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;',
      '}',
      '#' + PORTAL_ID + ' .lie-quick-save.lie-show{display:inline-flex;}',
      '#' + PORTAL_ID + ' .lie-quick-save:hover{background:var(--lie-surface);}',
      '#' + PORTAL_ID + ' .lie-quick-save .lie-fab-star{flex:0 0 auto;}',
      '#' + PORTAL_ID + ' .lie-quick-save[data-saved="true"] .lie-fab-star{color:var(--lie-green);}',
      '#' + PORTAL_ID + ' .lie-quick-save-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    ].join('\n');

    // ---------- React fiber bridge (read-only) ----------
    function fiberOf(el) {
      if (!el) return null;
      try {
        var keys = Object.keys(el);
        for (var i = 0; i < keys.length; i++) {
          var k = keys[i];
          if (k.indexOf('__reactFiber$') === 0 || k.indexOf('__reactInternalInstance$') === 0) {
            return el[k];
          }
        }
      } catch (e) {}
      return null;
    }

    function isEditorLike(ed) {
      return Boolean(ed && typeof ed === 'object' && typeof ed.execCommand === 'function');
    }

    function findEditorFromEl(el) {
      var node = fiberOf(el);
      var depth = 0;
      while (node && depth < 50) {
        var mp = node.memoizedProps;
        if (mp) {
          if (isEditorLike(mp.editor)) return mp.editor;
          if (isEditorLike(mp.value)) return mp.value;
        }
        var sn = node.stateNode;
        if (sn && typeof sn === 'object' && !sn.nodeType) {
          if (isEditorLike(sn.editor)) return sn.editor;
          if (sn.props && isEditorLike(sn.props.editor)) return sn.props.editor;
        }
        node = node.return;
        depth++;
      }
      return null;
    }

    function findPanelHooks(panelEl) {
      var hooks = { addEmoji: null, editor: null, onEmojiClick: null };
      var node = fiberOf(panelEl);
      var depth = 0;
      while (node && depth < 60) {
        var sn = node.stateNode;
        if (sn && typeof sn === 'object' && !sn.nodeType) {
          if (typeof sn.addEmoji === 'function' && !hooks.addEmoji) {
            hooks.addEmoji = sn.addEmoji.bind(sn);
          }
          if (sn.props && isEditorLike(sn.props.editor) && !hooks.editor) {
            hooks.editor = sn.props.editor;
          }
        }
        var mp = node.memoizedProps;
        if (mp && typeof mp === 'object') {
          if (typeof mp.onEmojiClick === 'function' && !hooks.onEmojiClick) {
            hooks.onEmojiClick = mp.onEmojiClick;
          }
          if (isEditorLike(mp.editor) && !hooks.editor) {
            hooks.editor = mp.editor;
          }
        }
        node = node.return;
        depth++;
      }
      return hooks;
    }

    function findVisibleEditor() {
      if (state.lastPanelHooks && isEditorLike(state.lastPanelHooks.editor)) {
        return state.lastPanelHooks.editor;
      }
      var ae = document.activeElement;
      if (ae && ae.closest) {
        var activeRoot = ae.closest('.lark__editor--chat .editor-kit-container') || ae.closest('.editor-kit-container');
        if (activeRoot) {
          var found = findEditorFromEl(activeRoot);
          if (found) {
            state.lastEditor = found;
            return found;
          }
        }
      }
      if (isEditorLike(state.lastEditor)) return state.lastEditor;
      var roots = document.querySelectorAll('.lark__editor--chat .editor-kit-container, .editor-kit-container[contenteditable="true"]');
      for (var i = 0; i < roots.length; i++) {
        var r = roots[i].getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          var ed = findEditorFromEl(roots[i]);
          if (ed) {
            state.lastEditor = ed;
            return ed;
          }
        }
      }
      return null;
    }

    function insertInlineEmoji(item) {
      if (!item || !item.key) return false;
      var label = cleanLabel(item.label) || item.key;
      var bracketText = '[' + label + ']';

      // Refresh hooks if panel is still mounted
      if (state.lastPanel && state.lastPanel.isConnected) {
        state.lastPanelHooks = findPanelHooks(state.lastPanel);
      }

      // 1. Official panel stateNode.addEmoji(text, key, larkEmojiKey) — inserts natively without closing panel!
      if (state.lastPanelHooks && typeof state.lastPanelHooks.addEmoji === 'function') {
        try {
          if (state.lastPanelHooks.addEmoji(bracketText, item.key, item.key) !== false) return recordRecent(item);
        } catch (e) {}
      }

      // 2. Active chat editor.execCommand('emoji', { text, key, larkEmojiKey })
      var editor = findVisibleEditor();
      if (editor) {
        try {
          if (editor.execCommand('emoji', { text: bracketText, key: item.key, larkEmojiKey: item.key }) !== false) {
            try {
              if (editor.selection && typeof editor.selection.focus === 'function') editor.selection.focus(false, true);
            } catch (e) {}
            return recordRecent(item);
          }
        } catch (e) {}
      }

      // 3. Fallback: onEmojiClick
      if (state.lastPanelHooks && typeof state.lastPanelHooks.onEmojiClick === 'function') {
        try {
          if (state.lastPanelHooks.onEmojiClick({ stopPropagation: function () {} }, bracketText, item.key, item.key) !== false) return recordRecent(item);
        } catch (e) {}
      }

      showToast('请先点击一个聊天输入框');
      return false;
    }

    function copyStickerImage(item, catalog, imgEl) {
      var urls = resolveImageUrls(item, catalog, { allowRemote: true });
      var src = (imgEl && imgEl.getAttribute('data-failed') !== 'true' &&
        (!catalog._marketMedia || imgEl.naturalWidth) && imgEl.currentSrc) || urls.fallback || urls.primary;
      if (!src) {
        showToast('无法获取贴纸图片地址');
        return;
      }
      function toPngBlob(blob) {
        if (blob.type === 'image/png') return Promise.resolve(blob);
        return new Promise(function (resolve, reject) {
          var img = new Image();
          img.crossOrigin = 'anonymous';
          var objUrl = URL.createObjectURL(blob);
          img.onload = function () {
            try {
              var canvas = document.createElement('canvas');
              canvas.width = img.naturalWidth || 128;
              canvas.height = img.naturalHeight || 128;
              var ctx = canvas.getContext('2d');
              ctx.drawImage(img, 0, 0);
              canvas.toBlob(function (png) {
                URL.revokeObjectURL(objUrl);
                if (png) resolve(png);
                else reject(new Error('toBlob failed'));
              }, 'image/png');
            } catch (err) {
              URL.revokeObjectURL(objUrl);
              reject(err);
            }
          };
          img.onerror = function (err) {
            URL.revokeObjectURL(objUrl);
            reject(err);
          };
          img.src = objUrl;
        });
      }

      var options = catalog._marketMedia && resolvePackUrl(src)
        ? { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' } : undefined;
      fetch(src, options)
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.blob();
        })
        .then(toPngBlob)
        .then(function (pngBlob) {
          if (navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof window.ClipboardItem === 'function') {
            return navigator.clipboard.write([new window.ClipboardItem({ 'image/png': pngBlob })]);
          }
          throw new Error('Clipboard API unavailable');
        })
        .then(function () {
          showToast('已复制贴纸图片，按 ⌘V 粘贴发送');
        })
        .catch(function () {
          showToast('复制失败，请检查网络或剪贴板权限');
        });
    }

    // ---------- Theme detection ----------
    function detectDarkTheme(panelEl) {
      try {
        var html = document.documentElement;
        var body = document.body;
        if (
          (html && (html.classList.contains('dark') || html.getAttribute('data-theme') === 'dark')) ||
          (body && (body.classList.contains('dark') || body.classList.contains('theme-dark') || body.getAttribute('data-theme') === 'dark'))
        ) {
          return true;
        }
        var target = panelEl || body;
        if (target && window.getComputedStyle) {
          var bg = window.getComputedStyle(target).backgroundColor || '';
          var m = bg.match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/);
          if (m) {
            var lum = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
            return lum < 128;
          }
        }
      } catch (e) {}
      return false;
    }

    // ---------- DOM / Portal ----------
    var portalEl = null;
    var fabEl = null;
    var panelEl = null;
    var toastEl = null;
    var toastTimer = null;
    var quickSaveEl = null;
    var quickSaveStarEl = null;
    var quickSaveTextEl = null;
    var quickSaveTarget = null;
    var quickSaveX = 0;
    var quickSaveY = 0;
    var quickSaveAnchored = false;
    var quickSaveRaf = 0;
    var quickSaveMutRaf = 0;
    var quickSaveTimers = [];
    var quickSaveObserver = null;
    var groupButtons = [];
    var gridEntries = [];
    var gridScroll;
    var gridTotal = 0;
    var focusedIndex = -1;
    var focusScope = '';
    var previewRetries = [];
    var focusTargets = Object.create(null);
    var panelComposing = false;
    var pendingRender = false;
    var isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || '');
    var shortcutMod = isMac ? '⌘' : 'Ctrl+';

    function showToast(msg) {
      if (!toastEl) return;
      toastEl.textContent = String(msg || '');
      toastEl.classList.add('lie-show');
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(function () {
        toastEl.classList.remove('lie-show');
      }, 2200);
    }

    function ensureStyle() {
      if (document.getElementById(STYLE_ID)) return;
      var style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = CSS;
      (document.head || document.documentElement).appendChild(style);
    }

    function ensurePortal() {
      ensureStyle();
      portalEl = document.getElementById(PORTAL_ID);
      if (portalEl) return;
      portalEl = document.createElement('div');
      portalEl.id = PORTAL_ID;

      fabEl = document.createElement('button');
      fabEl.type = 'button';
      fabEl.className = 'lie-fab';
      fabEl.innerHTML = '<span class="lie-fab-star">★</span><span>行内收藏</span>';
      fabEl.addEventListener('mousedown', function (e) {
        e.preventDefault();
        e.stopPropagation();
      });
      fabEl.addEventListener('click', function (e) {
        e.stopPropagation();
        openOverlay();
      });

      panelEl = document.createElement('div');
      panelEl.className = 'lie-panel';
      panelEl.setAttribute('tabindex', '-1');
      panelEl.addEventListener('mousedown', function (e) {
        // Keep chat editor focused unless clicking an input inside our panel
        var tag = e.target && e.target.tagName;
        if (!/^(INPUT|TEXTAREA|SELECT|OPTION)$/.test(tag) && !(e.target && e.target.closest && e.target.closest('label'))) {
          e.preventDefault();
        }
        e.stopPropagation();
      });
      panelEl.addEventListener('click', function (e) {
        e.stopPropagation();
      });
      panelEl.addEventListener('compositionstart', function () {
        panelComposing = true;
      });
      panelEl.addEventListener('compositionend', function () {
        panelComposing = false;
        if (pendingRender && state.open) {
          pendingRender = false;
          renderPanel();
        }
      });

      toastEl = document.createElement('div');
      toastEl.className = 'lie-toast';

      quickSaveEl = document.createElement('button');
      quickSaveEl.type = 'button';
      quickSaveEl.className = 'lie-quick-save';
      quickSaveStarEl = document.createElement('span');
      quickSaveStarEl.className = 'lie-fab-star';
      quickSaveTextEl = document.createElement('span');
      quickSaveTextEl.className = 'lie-quick-save-text';
      quickSaveEl.appendChild(quickSaveStarEl);
      quickSaveEl.appendChild(quickSaveTextEl);
      quickSaveEl.addEventListener('mousedown', function (e) {
        e.preventDefault();
        e.stopPropagation();
      });
      quickSaveEl.addEventListener('click', function (e) {
        e.stopPropagation();
        if (quickSaveTarget) {
          var savedKey = quickSaveTarget.key;
          var res = mergeFavorites(state.favorites, [quickSaveTarget]);
          if (!saveFavoritesToStorage(res.items)) {
            showToast('保存收藏失败，请检查本地存储空间');
            hideQuickSave();
            return;
          }
          state.favorites = res.items;
          backfillFavoritesMetadata([savedKey]);
          showToast(res.added ? '已收藏「' + quickSaveTarget.label + '」' : '该表情已在收藏中');
          if (state.open) renderPanel();
        }
        hideQuickSave();
      });

      portalEl.appendChild(fabEl);
      portalEl.appendChild(panelEl);
      portalEl.appendChild(quickSaveEl);
      portalEl.appendChild(toastEl);
      document.body.appendChild(portalEl);
    }

    var NATIVE_MENU_SELECTOR = '.messenger__context-menu,.ud__context-menu__wrap,.ud__context-menu__overlay,.message-action-menu,.message-menu,.ud__dropdown__menu,.ud__menu:not(.ud__menu-hidden),[role="menu"]';

    function computeQuickSaveRect(x, y, pw, ph, vw, vh, mr) {
      var m = 8, g = 8, l, t, S, cl = function (v, max) { return Math.max(m, Math.min(max, v)); };
      x = +x || 0; y = +y || 0; vw = +vw || 0; vh = +vh || 0;
      pw = Math.max(0, Math.round(pw || 0)); ph = Math.max(0, Math.round(ph || 0));
      var maxL = Math.max(m, vw - pw - m), maxT = Math.max(m, vh - ph - m);
      if (!mr || !(mr.width >= 60) || !(mr.height >= 36)) {
        l = cl(x + 12, maxL); t = y - ph - 12 >= m ? cl(y - ph - 12, maxT) : cl(y + 12, maxT);
      } else {
        var ml = +mr.left || 0, mt = +mr.top || 0, r = ml + (+mr.width || 0), b = mt + (+mr.height || 0);
        var mlc = cl(ml, maxL), st = cl(y - ph / 2, maxT), i;
        if (mt - g - ph >= m) { l = mlc; t = mt - g - ph; }
        else if (b + g + ph <= vh - m) { l = mlc; t = b + g; }
        else if (r + g + pw <= vw - m) { l = r + g; t = st; }
        else if (ml - g - pw >= m) { l = ml - g - pw; t = st; }
        else {
          S = [mt - m - g, vh - m - b - g, vw - m - r - g, ml - g - m]; i = S[0] >= S[1] ? 0 : 1;
          if (S[2] > S[i]) i = 2; if (S[3] > S[i]) i = 3;
          l = i === 2 ? cl(r + g, maxL) : i === 3 ? cl(ml - g - pw, maxL) : mlc;
          t = i === 0 ? cl(mt - g - ph, maxT) : i === 1 ? cl(b + g, maxT) : st;
        }
      }
      return { left: Math.round(l), top: Math.round(t), width: pw, height: ph };
    }

    function findNativeContextMenu(x, y) {
      var list, near = [], i, el, r, n, cs, st, d, v, o, dx, dy, dist, vw = +window.innerWidth || 0, vh = +window.innerHeight || 0;
      try { list = document.querySelectorAll(NATIVE_MENU_SELECTOR); } catch (e) { return null; }
      for (i = 0; list && i < list.length; i++) {
        el = list[i]; r = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        if (!r || !(r.width >= 60) || !(r.height >= 36) || (vw && r.width > vw * .75) || (vh && r.height > vh * .92)) continue;
        for (n = el; n; n = n.parentNode) if (n.id === PORTAL_ID || (n.classList && (n.classList.contains('ud__context-menu__mask') || n.classList.contains('ud__menu-hidden'))) || /ud__context-menu__mask|ud__menu-hidden/.test(n.className || '')) break;
        if (n) continue;
        cs = window.getComputedStyle ? window.getComputedStyle(el) : null; st = el.style || {};
        d = (cs && cs.display) || st.display; v = (cs && cs.visibility) || st.visibility;
        o = cs && cs.opacity !== undefined && cs.opacity !== '' ? cs.opacity : st.opacity;
        if (d === 'none' || v === 'hidden' || o === '0' || (o !== undefined && o !== '' && +o === 0)) continue;
        dx = x < r.left ? r.left - x : x > r.left + r.width ? x - r.left - r.width : 0;
        dy = y < r.top ? r.top - y : y > r.top + r.height ? y - r.top - r.height : 0;
        dist = dx * dx + dy * dy;
        if (dist <= 9216) near.push([r.width * r.height, el]);
      }
      if (!near.length) return null;
      var best = near[0];
      for (i = 1; i < near.length; i++) if (near[i][0] > best[0]) best = near[i];
      return best[1];
    }

    function quickSaveInPortal(node) {
      for (var n = node; n; n = n.parentNode) if (n.id === PORTAL_ID) return true;
      return false;
    }

    function hideQuickSave() {
      quickSaveTimers.forEach(function (id) { clearTimeout(id); }); quickSaveTimers = [];
      if (window.cancelAnimationFrame) {
        if (quickSaveRaf) window.cancelAnimationFrame(quickSaveRaf);
        if (quickSaveMutRaf) window.cancelAnimationFrame(quickSaveMutRaf);
      }
      quickSaveRaf = 0; quickSaveMutRaf = 0;
      if (quickSaveObserver && quickSaveObserver.disconnect) quickSaveObserver.disconnect(); quickSaveObserver = null;
      if (quickSaveEl) { quickSaveEl.classList.remove('lie-show'); quickSaveEl.style.visibility = ''; }
      quickSaveTarget = null; quickSaveAnchored = false;
    }

    function repositionQuickSave(show) {
      if (!quickSaveTarget || !quickSaveEl) return;
      var menu = findNativeContextMenu(quickSaveX, quickSaveY);
      if (quickSaveAnchored && !menu) { hideQuickSave(); return; }
      if (menu) quickSaveAnchored = true;
      var mr = menu ? menu.getBoundingClientRect() : null;
      var rect = computeQuickSaveRect(quickSaveX, quickSaveY, quickSaveEl.offsetWidth || 160, quickSaveEl.offsetHeight || 30, window.innerWidth || 1280, window.innerHeight || 800, mr);
      quickSaveEl.style.left = rect.left + 'px'; quickSaveEl.style.top = rect.top + 'px'; quickSaveEl.classList.add('lie-show');
      if (show && quickSaveEl.style.visibility === 'hidden') quickSaveEl.style.visibility = '';
    }

    function showQuickSave(item, x, y) {
      ensurePortal(); if (!quickSaveEl) return;
      bringPortalToFront(false); syncTheme(); hideQuickSave();
      quickSaveX = +x || 0; quickSaveY = +y || 0; quickSaveTarget = item;
      var saved = state.favorites.some(function (f) { return f.key === item.key; }), label = cleanLabel(item.label) || item.key || '';
      quickSaveStarEl.textContent = saved ? '✓' : '★';
      quickSaveTextEl.textContent = (saved ? '已收藏「' : '收藏「') + label + '」';
      quickSaveEl.setAttribute('data-saved', saved ? 'true' : 'false');
      var defer = !TEST_MODE && typeof window.requestAnimationFrame === 'function';
      quickSaveEl.style.visibility = defer ? 'hidden' : ''; quickSaveEl.classList.add('lie-show');
      if (defer) quickSaveRaf = window.requestAnimationFrame(function () { quickSaveRaf = 0; repositionQuickSave(true); });
      else repositionQuickSave(true);
      [35, 100, 220].forEach(function (ms) { quickSaveTimers.push(setTimeout(function () { repositionQuickSave(false); }, ms)); });
      quickSaveTimers.push(setTimeout(hideQuickSave, 4500));
      if (!quickSaveObserver && window.MutationObserver && document.body) {
        try {
          quickSaveObserver = new window.MutationObserver(function (records) {
            if (!quickSaveTarget) return;
            var relevant = !records || !records.length;
            for (var i = 0; !relevant && i < records.length; i++) {
              if (!records[i] || !quickSaveInPortal(records[i].target)) relevant = true;
            }
            if (!relevant) return;
            if (!TEST_MODE && typeof window.requestAnimationFrame === 'function') {
              if (quickSaveMutRaf) return;
              quickSaveMutRaf = window.requestAnimationFrame(function () {
                quickSaveMutRaf = 0;
                if (quickSaveTarget) repositionQuickSave(false);
              });
              return;
            }
            repositionQuickSave(false);
          });
          quickSaveObserver.observe(document.body, { childList: true, subtree: true });
        } catch (e) { quickSaveObserver = null; }
      }
    }

    function syncTheme() {
      state.dark = detectDarkTheme(state.lastPanel);
      if (portalEl) {
        portalEl.setAttribute('data-theme', state.dark ? 'dark' : 'light');
      }
    }

    function findNativeEmojiPanel() {
      var scrollers = document.querySelectorAll('.emoji-panel-body');
      for (var i = 0; i < scrollers.length; i++) {
        var parent = scrollers[i].parentElement;
        if (!parent) continue;
        var rect = parent.getBoundingClientRect();
        if (rect.width > 180 && rect.height > 180) return parent;
      }
      return null;
    }

    function bringPortalToFront(force) {
      if (!portalEl || !document.body || portalEl.parentNode !== document.body) return;
      if (!portalEl.nextSibling) return;
      if (!force && document.activeElement && portalEl.contains(document.activeElement)) return;
      document.body.appendChild(portalEl);
    }

    function computeOverlayRect(nativeRect, editorRect, viewport) {
      var vw = Math.max(320, Math.round((viewport && viewport.width) || 0));
      var vh = Math.max(320, Math.round((viewport && viewport.height) || 0));
      var margin = 8;
      var maxW = Math.max(240, vw - margin * 2);
      var maxH = Math.max(240, vh - margin * 2);
      var w, h, left, top;
      if (nativeRect && nativeRect.width > 0 && nativeRect.height > 0) {
        w = Math.min(maxW, Math.round(Math.max(360, nativeRect.width)));
        h = Math.min(maxH, Math.round(Math.max(360, nativeRect.height)));
        left = Math.round(nativeRect.left);
        top = Math.round(nativeRect.top);
      } else {
        w = Math.min(maxW, 460);
        h = Math.min(maxH, 420);
        left = Math.round((vw - w) / 2);
        top = Math.round(vh - h - 110);
        if (editorRect && editorRect.width > 0 && editorRect.top > 100) {
          left = Math.round(editorRect.left);
          top = Math.round(editorRect.top - h - 12);
        }
      }
      left = Math.min(Math.max(margin, vw - w - margin), Math.max(margin, left));
      top = Math.min(Math.max(margin, vh - h - margin), Math.max(margin, top));
      return { left: left, top: top, width: w, height: h };
    }

    function positionOverlay() {
      if (!panelEl) return;
      var nativePanel = findNativeEmojiPanel();
      var nativeRect = nativePanel ? nativePanel.getBoundingClientRect() : null;
      var editorRoot = nativeRect ? null : document.querySelector('.lark__editor--chat .editor-kit-container');
      var editorRect = editorRoot ? editorRoot.getBoundingClientRect() : null;
      var rect = computeOverlayRect(nativeRect, editorRect, {
        width: window.innerWidth || 1280,
        height: window.innerHeight || 800,
      });
      panelEl.style.left = rect.left + 'px';
      panelEl.style.top = rect.top + 'px';
      panelEl.style.width = rect.width + 'px';
      panelEl.style.height = rect.height + 'px';
    }

    function positionFab(nativePanel) {
      if (!fabEl) return;
      if (!nativePanel || state.open) {
        fabEl.classList.remove('lie-show');
        return;
      }
      bringPortalToFront(false);
      var r = nativePanel.getBoundingClientRect();
      var vw = window.innerWidth || 1280;
      var vh = window.innerHeight || 800;
      var left = Math.min(Math.max(8, vw - 104), Math.max(8, Math.round(r.right - 96)));
      var top = Math.min(Math.max(8, vh - 36), Math.max(8, Math.round(r.bottom - 76)));
      fabEl.style.left = left + 'px';
      fabEl.style.top = top + 'px';
      fabEl.classList.add('lie-show');
    }

    function openOverlay(preferredView) {
      ensurePortal();
      bringPortalToFront(true);
      var nativePanel = findNativeEmojiPanel();
      if (nativePanel) {
        state.lastPanel = nativePanel;
        state.lastPanelHooks = findPanelHooks(nativePanel);
      }
      if (['favorites', 'recent', 'catalog', 'market'].includes(preferredView)) {
        if (state.view !== preferredView) {
          state.activeGroupId = '';
          state.marketPreview = null;
          state.shownLimit = PAGE_SIZE;
        }
        state.view = preferredView;
        state.userSelectedTab = true;
      } else if (!TEST_MODE && !state.userSelectedTab && !state.favorites.length && !state.catalogs.length) {
        state.view = 'market';
      }
      syncTheme();
      state.open = true;
      positionOverlay();
      if (fabEl) fabEl.classList.remove('lie-show');
      panelEl.classList.add('lie-open');
      if (state.view === 'market') refreshMarkets(false);
      backfillFavoritesMetadata();
      renderPanel();
    }

    function closeOverlay() {
      state.open = false;
      state.editing = false;
      state.addingOpen = false;
      state.settingsOpen = false;
      state.groupEdit = null;
      focusScope = '';
      if (panelEl) panelEl.classList.remove('lie-open');
      var nativePanel = findNativeEmojiPanel();
      positionFab(nativePanel);
    }

    function getActiveCatalog() {
      if (!state.catalogs.length) return null;
      for (var i = 0; i < state.catalogs.length; i++) {
        if (state.catalogs[i].id === state.activeCatalogId) return state.catalogs[i];
      }
      state.activeCatalogId = state.catalogs[0].id;
      return state.catalogs[0];
    }

    function updateGroupFade(groupsEl) {
      if (!groupsEl) return;
      var left = groupsEl.scrollLeft > 2;
      var right = groupsEl.scrollLeft + groupsEl.clientWidth < groupsEl.scrollWidth - 2;
      groupsEl.setAttribute('data-fade', left && right ? 'both' : left ? 'left' : right ? 'right' : 'none');
    }

    function createImgNode(item, catalog, fallbackText) {
      function makeFallback(text) {
        var fb = document.createElement('span');
        fb.className = 'lie-fallback';
        fb.textContent = text;
        return fb;
      }
      var urls = resolveImageUrls(item, catalog);
      if (state.remotePreview && !urls.fallback && IMAGE_ASSET_KEY.test(item.imageKey || '')) {
        var cdn = resolveImageUrls(item, DEFAULT_PREVIEW_BASES).fallback;
        if (cdn !== urls.primary) urls.fallback = cdn;
      }
      if (!urls.primary) return makeFallback(fallbackText);
      var img = document.createElement('img');
      img.alt = fallbackText;
      img.loading = 'lazy';
      img.decoding = 'async';
      if (catalog && catalog._marketMedia) img.referrerPolicy = 'no-referrer';
      var attempt = 0;
      var failedText;
      function retryUrl(src) {
        if (!attempt || !/^https?:\/\//i.test(src)) return src;
        try {
          var url = new URL(src);
          if (!url.search) url.searchParams.set('_lie_retry', Date.now() + '-' + attempt);
          return url.href;
        } catch (e) { return src; }
      }
      function load() {
        var fallback = urls.fallback;
        img.setAttribute('data-failed', 'false');
        img.onerror = function () {
          if (fallback && state.remotePreview) {
            var next = retryUrl(fallback);
            fallback = '';
            img.src = next;
            return;
          }
          img.onerror = null;
          img.setAttribute('data-failed', 'true');
          if (img.parentNode) {
            failedText = makeFallback(fallbackText || '✦');
            if (img.className) failedText.className += ' ' + img.className;
            failedText.setAttribute('data-failed', 'true');
            img.parentNode.replaceChild(failedText, img);
          }
        };
        if (attempt) img.removeAttribute('src');
        img.src = retryUrl(urls.primary);
      }
      previewRetries.push(function () {
        if (!failedText || !failedText.parentNode) return false;
        var placeholder = failedText;
        attempt++;
        load();
        failedText = null;
        placeholder.parentNode.replaceChild(img, placeholder);
        return true;
      });
      load();
      return img;
    }

    function retryPreviews() {
      var count = previewRetries.filter(function (retry) { return retry(); }).length;
      showToast(count ? '正在重试 ' + count + ' 张预览图' : '没有加载失败的预览图');
    }

    function panelButton(label, className, onClick) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = className;
      button.textContent = label;
      button.addEventListener('click', onClick);
      return button;
    }

    function updateGridFocus(index, reveal) {
      if (gridEntries[focusedIndex]) gridEntries[focusedIndex].cell.setAttribute('data-focused', 'false');
      focusedIndex = index;
      var entry = gridEntries[index];
      if (!entry) return;
      entry.cell.setAttribute('data-focused', 'true');
      if (reveal && entry.cell.scrollIntoView) entry.cell.scrollIntoView({ block: 'nearest' });
    }

    function toggleImport() {
      state.addingOpen = state.view !== 'favorites' || !state.addingOpen;
      state.view = 'favorites';
      state.userSelectedTab = true;
      state.editing = false;
      state.groupEdit = null;
      state.marketPreview = null;
      state.activeGroupId = '';
      renderPanel();
      var field = panelEl.querySelector(state.addingOpen ? 'textarea' : '.lie-search');
      if (field) field.focus();
    }

    function renderSettings() {
      var settings = appendMarketText(panelEl, 'lie-settings', '');
      settings.hidden = !state.settingsOpen;
      var label = document.createElement('label');
      var checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = state.remotePreview;
      checkbox.addEventListener('change', function () {
        state.remotePreview = checkbox.checked;
        writeStorage(REMOTE_PREVIEW_LS_KEY, state.remotePreview);
        renderPanel();
        var next = panelEl.querySelector('.lie-settings input');
        if (next) next.focus();
      });
      label.appendChild(checkbox);
      appendMarketText(label, '', '缺图时从飞书 CDN 联网补图', 'span');
      settings.appendChild(label);
      settings.appendChild(panelButton('重试失败预览 (' + shortcutMod + 'R)', 'lie-btn', retryPreviews));
      return settings;
    }

    function renderPanel() {
      if (!panelEl || !state.open) return;
      var activeElement = document.activeElement;
      var prevPanelFocus = panelEl.contains(activeElement);
      var prevFocusId = prevPanelFocus && activeElement && typeof activeElement.getAttribute === 'function'
        ? (activeElement.getAttribute('data-focus-id') || '') : '';
      var prevSearchFocus = prevPanelFocus && activeElement.classList.contains('lie-search');
      var prevSelStart = prevPanelFocus && activeElement && typeof activeElement.selectionStart === 'number'
        ? activeElement.selectionStart : null;
      var prevSelEnd = prevPanelFocus && activeElement && typeof activeElement.selectionEnd === 'number'
        ? activeElement.selectionEnd : prevSelStart;
      var scrollTop = gridScroll ? gridScroll.scrollTop : 0;
      var previousScope = focusScope;
      var previousSelection = gridEntries[focusedIndex];

      panelEl.innerHTML = '';
      groupButtons = [];
      gridEntries = [];
      gridScroll = null;
      previewRetries = [];
      focusTargets = Object.create(null);

      // 1. Topbar
      var topbar = document.createElement('div');
      topbar.className = 'lie-topbar';

      var tabs = document.createElement('div');
      tabs.className = 'lie-tabs';

      [['favorites', '★ 收藏 (' + state.favorites.length + ')'], ['recent', '最近'], ['catalog', '已装词库'], ['market', '市场']].forEach(function (tab) {
        var button = panelButton(tab[1], 'lie-tab', function () {
          if (state.view !== tab[0]) {
            state.editing = false;
            state.addingOpen = false;
            state.groupEdit = null;
            state.marketForm = false;
            state.marketPreview = null;
            state.activeGroupId = '';
          }
          state.view = tab[0];
          state.userSelectedTab = true;
          state.shownLimit = PAGE_SIZE;
          if (state.view === 'market') refreshMarkets(false);
          renderPanel();
        });
        button.setAttribute('data-active', String(state.view === tab[0]));
        tabs.appendChild(button);
      });
      topbar.appendChild(tabs);

      var actions = document.createElement('div');
      actions.className = 'lie-actions';

      if (state.view === 'favorites') {
        if (!state.editing) {
          var addBtn = document.createElement('button');
          addBtn.type = 'button';
          addBtn.className = 'lie-btn';
          addBtn.textContent = '+ 导入';
          addBtn.addEventListener('click', toggleImport);
          actions.appendChild(addBtn);
        }
        if (state.favorites.length || state.groups.length || state.editing) {
          var manageBtn = document.createElement('button');
          manageBtn.type = 'button';
          manageBtn.className = 'lie-btn';
          if (state.editing) manageBtn.setAttribute('data-done', 'true');
          manageBtn.textContent = state.editing ? '完成' : '管理';
          manageBtn.addEventListener('click', function () {
            state.editing = !state.editing;
            state.addingOpen = false;
            renderPanel();
          });
          actions.appendChild(manageBtn);
        }
        if (state.editing && (state.favorites.length || state.groups.length)) {
          var expBtn = document.createElement('button');
          expBtn.type = 'button';
          expBtn.className = 'lie-btn';
          expBtn.textContent = '导出';
          expBtn.addEventListener('click', function () {
            var json = JSON.stringify({ items: state.favorites, groups: state.groups }, null, 2);
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(json).then(function () {
                showToast('已复制收藏 JSON 到剪贴板');
              });
            }
          });
          actions.appendChild(expBtn);
        }
      } else if (state.view === 'recent' && state.recent.length) {
        actions.appendChild(panelButton('清空最近', 'lie-btn', function () {
          state.recent = [];
          writeStorage(RECENT_LS_KEY, state.recent);
          renderPanel();
          showToast('已清空最近使用');
        }));
      }

      var settings = panelButton('···', 'lie-btn', function () {
        state.settingsOpen = !state.settingsOpen;
        settingsMenu.hidden = !state.settingsOpen;
        settings.setAttribute('aria-expanded', String(state.settingsOpen));
      });
      settings.setAttribute('aria-label', '预览设置');
      settings.setAttribute('aria-expanded', String(state.settingsOpen));
      actions.appendChild(settings);

      var closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'lie-btn';
      closeBtn.title = '返回原面板 (Esc)';
      closeBtn.textContent = '✕';
      closeBtn.addEventListener('click', closeOverlay);
      actions.appendChild(closeBtn);
      topbar.appendChild(actions);
      panelEl.appendChild(topbar);
      var settingsMenu = renderSettings();

      // 2. Search input
      var searchWrap = document.createElement('div');
      searchWrap.className = 'lie-search-wrap';
      var searchInput = document.createElement('input');
      searchInput.type = state.view === 'market' ? 'text' : 'search';
      searchInput.setAttribute('role', 'searchbox');
      searchInput.setAttribute('data-focus-id', 'search');
      searchInput.className = 'lie-search';
      focusTargets.search = searchInput;
      var preview = state.view === 'market' && state.marketPreview;
      var browsing = state.view === 'market' && !preview;
      searchInput.placeholder = browsing ? '搜索词库名称、标签、拼音或 ID…' :
        state.view === 'recent' ? '搜索最近使用（中文 / 拼音 / ID）…' : '搜索当前分组（中文 / 拼音 / ID），切到「全部」可跨组搜索';
      searchInput.title = searchInput.placeholder;
      searchInput.value = browsing ? state.marketQuery : preview ? preview.query : state.query;
      searchInput.addEventListener('input', function (e) {
        if (browsing) state.marketQuery = searchInput.value;
        else if (preview) preview.query = searchInput.value;
        else state.query = searchInput.value;
        if (e && e.isComposing) return;
        state.shownLimit = PAGE_SIZE;
        renderPanel();
      });
      searchWrap.appendChild(searchInput);
      panelEl.appendChild(searchWrap);

      // 3. View body
      if (state.view === 'favorites') {
        renderFavoritesBody();
      } else if (state.view === 'recent') {
        var recent = filterFavoriteItems(state.recent, state.query);
        if (recent.length) renderEmojiGrid(recent.map(function (item) { return { item: item }; }), false, true);
        else appendMarketText(panelEl, 'lie-empty', state.query.trim() ? '没有匹配的最近表情' : '暂无最近使用的行内表情');
      } else if (state.view === 'catalog') {
        renderCatalogBody();
      } else {
        renderMarketBody();
      }

      focusScope = JSON.stringify([state.view, state.activeCatalogId, state.allCatalogs, state.favoriteGroupId,
        state.activeGroupId, preview && preview.pack.packUrl, searchInput.value]);
      var sameScope = previousScope === focusScope;
      if (gridScroll && sameScope) gridScroll.scrollTop = scrollTop;
      var next = sameScope && previousSelection ? gridEntries.findIndex(function (entry) {
        return entry.item === previousSelection.item || (state.view === 'recent' && entry.item.key === previousSelection.item.key);
      }) : -1;
      var moved = next >= 0 && next !== focusedIndex;
      if (next === -1 && gridEntries.length) next = sameScope ? Math.max(0, Math.min(focusedIndex, gridEntries.length - 1)) : 0;
      updateGridFocus(next, moved);
      var mode = gridEntries.some(function (entry) { return entry.columns === 4; }) ?
        (gridEntries.some(function (entry) { return entry.columns === 5; }) ? '插入/复制' : '复制') : '插入';
      appendMarketText(panelEl, 'lie-shortcuts', '方向键选择 · ↵ ' + mode + ' · 右键/' + shortcutMod + 'D 收藏 · ' +
        shortcutMod + '1-9 切组 · ' + shortcutMod + 'I 导入 · ' + shortcutMod + 'R 重试 · Esc 关闭');

      var restoreTarget = prevFocusId && focusTargets[prevFocusId]
        ? focusTargets[prevFocusId]
        : (prevSearchFocus ? searchInput : (prevPanelFocus && !panelEl.contains(document.activeElement) ? panelEl : null));
      if (restoreTarget && typeof restoreTarget.focus === 'function') {
        restoreTarget.focus();
        if (typeof prevSelStart === 'number' && typeof restoreTarget.setSelectionRange === 'function') {
          try {
            restoreTarget.setSelectionRange(prevSelStart, prevSelEnd);
          } catch (e) {}
        }
      }
    }

    function renderFavoritesBody() {
      var activeGroup = state.groups.find(function (g) { return g.id === state.favoriteGroupId; });
      var byKey = new Map(state.favorites.map(function (item) { return [item.key, item]; }));
      var groups = renderGroupStrip(state.groups, state.favoriteGroupId, function (id) {
        state.favoriteGroupId = id;
        state.groupEdit = null;
        state.shownLimit = PAGE_SIZE;
        renderPanel();
      }, byKey);
      groups.appendChild(panelButton('+ 新建分组', 'lie-group', function () { editGroup(null); }));
      if (activeGroup) {
        var controls = appendMarketText(panelEl, 'lie-market-tools', '');
        controls.appendChild(panelButton('重命名', 'lie-btn', function () { editGroup(activeGroup); }));
        controls.appendChild(panelButton('删除分组', 'lie-btn', function () {
          var next = state.groups.filter(function (group) { return group.id !== activeGroup.id; });
          if (!commitGroups(next)) return;
          state.favoriteGroupId = '';
          state.groupEdit = null;
          renderPanel();
          showToast('已删除分组，收藏保留');
        }));
      }
      if (state.groupEdit) renderGroupForm();
      if (state.addingOpen && !state.editing) {
        var form = document.createElement('form');
        form.className = 'lie-add-form lie-import-form';
        var input = document.createElement('textarea');
        input.className = 'lie-add-input';
        input.setAttribute('data-focus-id', 'import-draft');
        focusTargets['import-draft'] = input;
        input.placeholder = '粘贴文档表情、表格、JSON 或行内 key';
        input.setAttribute('aria-label', input.placeholder);
        input.value = state.importDraft;
        input.spellcheck = false;
        var targetGroup = document.createElement('input');
        targetGroup.className = 'lie-add-input';
        targetGroup.setAttribute('data-focus-id', 'import-group');
        focusTargets['import-group'] = targetGroup;
        targetGroup.placeholder = '目标分组（可选；留空仅收藏或保留 JSON 分组）';
        targetGroup.setAttribute('aria-label', '目标分组');
        targetGroup.setAttribute('list', 'lark-inline-emoji-import-groups');
        targetGroup.value = state.importGroupName;
        targetGroup.addEventListener('input', function () { state.importGroupName = targetGroup.value; });
        var options = document.createElement('datalist');
        options.id = 'lark-inline-emoji-import-groups';
        state.groups.forEach(function (group) {
          var option = document.createElement('option');
          option.value = group.name;
          options.appendChild(option);
        });
        var submit = document.createElement('button');
        submit.type = 'submit';
        submit.className = 'lie-add-submit';
        submit.textContent = '导入';
        var parsed;
        var catalogButton = panelButton('导入为本地词库', 'lie-btn', async function () {
          if (!parsed.catalog) return;
          var cat = parsed.catalog;
          if (state.localCatalogs.some(function (c) { return c.id === cat.id; })) {
            showToast('已有同 ID 的本地词库，请先调整 JSON 中的 ID');
            return;
          }
          await setInstalledCatalog(cat.id, cat, false);
          clearImport();
          state.view = 'catalog';
          state.allCatalogs = false;
          state.activeCatalogId = cat.id;
          state.activeGroupId = '';
          state.shownLimit = PAGE_SIZE;
          renderPanel();
          showToast('已导入本地词库');
        });
        var hint = document.createElement('div');
        hint.className = 'lie-hint lie-import-hint';
        hint.setAttribute('aria-live', 'polite');
        function syncImport() {
          state.importDraft = input.value;
          parsed = parseEmojiImportInput(input.value);
          catalogButton.hidden = !parsed.catalog;
          catalogButton.style.display = parsed.catalog ? '' : 'none';
          hint.textContent = state.importHint || (parsed.catalog ? '检测到完整词库，可导入到「已装词库」' : '');
        }
        function clearImport() {
          state.importDraft = '';
          state.importHint = '';
          state.importGroupName = '';
          state.addingOpen = false;
        }
        input.addEventListener('input', function () { state.importHint = ''; syncImport(); });
        input.addEventListener('paste', function (e) {
          var html = e.clipboardData && e.clipboardData.getData('text/html');
          if (!html) return;
          var items = parseEmojiImportInput('', html).inlineItems;
          if (!items.length) return;
          e.preventDefault();
          var lines = items.map(function (it) {
            var label = /[\s,，;；|"\\]/.test(it.label) ? JSON.stringify(it.label) : it.label;
            return it.key + '=' + label + (it.imageKey ? '|' + it.imageKey : '');
          }).join('\n');
          var start = input.selectionStart;
          var end = input.selectionEnd;
          if (start > 0 && input.value[start - 1] !== '\n') lines = '\n' + lines;
          if (end < input.value.length && input.value[end] !== '\n') lines += '\n';
          input.setRangeText(lines, start, end, 'end');
          state.importHint = '已从剪贴板文档识别 ' + items.length + ' 个行内表情，点击「导入」即可收藏';
          syncImport();
        });
        form.appendChild(input);
        form.appendChild(targetGroup);
        form.appendChild(options);
        var buttons = appendMarketText(form, 'lie-actions', '');
        buttons.appendChild(submit);
        buttons.appendChild(catalogButton);
        form.addEventListener('submit', function (e) {
          e.preventDefault();
          syncImport();
          state.importGroupName = targetGroup.value;
          var groupName = normalizeGroupName(targetGroup.value);
          if (!parsed.inlineItems.length && !(parsed.groups && parsed.groups.length && !groupName)) {
            showToast(
              parsed.imageKeys.length
                ? '贴纸不能作为行内表情收藏，请导入为词库'
                : '请至少输入一个有效的行内表情 key'
            );
            return;
          }
          var merged = mergeFavorites(state.favorites, parsed.inlineItems);
          var keys = parsed.inlineItems.map(function (it) { return it.key; });
          var next = state.groups.slice();
          var id = '';
          if (groupName) {
            id = mergeFavoriteGroup(next, groupName, keys);
          } else if (parsed.groups) {
            var favoriteKeys = new Set(merged.items.map(function (item) { return item.key; }));
            parsed.groups.forEach(function (group) {
              mergeFavoriteGroup(next, group.name, group.keys.filter(function (key) { return favoriteKeys.has(key); }), group.id);
            });
          }
          if (groupName || (parsed.groups && parsed.groups.length)) {
            if (!commitGroups(next, keys.length ? merged.items : undefined)) return;
          } else {
            if (!saveFavoritesToStorage(merged.items)) {
              showToast('保存收藏失败，请检查本地存储空间');
              return;
            }
            state.favorites = merged.items;
          }
          state.favoriteGroupId = id;
          backfillFavoritesMetadata(keys);
          showToast(groupName ? '已归入「' + groupName + '」' : merged.added ? '已收藏 ' + merged.added + ' 个表情' :
            parsed.groups && parsed.groups.length ? '已导入分组' : '这些表情已在收藏中');
          clearImport();
          renderPanel();
        });
        syncImport();
        panelEl.appendChild(form);
        panelEl.appendChild(hint);
      }

      var q = state.query.trim();
      var keys = activeGroup && new Set(activeGroup.keys);
      var list = filterFavoriteItems(keys ? state.favorites.filter(function (item) { return keys.has(item.key); }) : state.favorites, q, activeGroup);

      if (!list.length) {
        var empty = document.createElement('div');
        empty.className = 'lie-empty';
        empty.textContent = q ? '没有匹配的收藏表情' : activeGroup ? '本组暂无表情，可在「全部」→「管理」中归组' : '暂无收藏的行内表情';
        if (!q && !activeGroup) {
          var goBtn = document.createElement('button');
          goBtn.type = 'button';
          goBtn.className = 'lie-more';
          if (state.catalogs.length > 0) {
            goBtn.textContent = '去已装词库挑表情';
            goBtn.addEventListener('click', function () {
              state.view = 'catalog';
              state.userSelectedTab = true;
              renderPanel();
            });
          } else {
            goBtn.textContent = '去表情包市场挑表情';
            goBtn.addEventListener('click', function () {
              state.view = 'market';
              state.userSelectedTab = true;
              refreshMarkets(false);
              renderPanel();
            });
          }
          empty.appendChild(goBtn);
        }
        panelEl.appendChild(empty);
        return;
      }

      renderEmojiGrid(list.map(function (item) { return { item: item }; }), state.editing, false);
    }

    function editGroup(group) {
      state.addingOpen = false;
      state.groupEdit = { id: group ? group.id : '', name: group ? group.name : '' };
      renderPanel();
      var input = panelEl.querySelector('.lie-group-form input');
      if (input) input.focus();
    }

    function renderGroupForm() {
      var edit = state.groupEdit;
      var form = appendMarketText(panelEl, 'lie-add-form lie-group-form', '', 'form');
      var input = document.createElement('input');
      input.className = 'lie-add-input';
      input.setAttribute('data-focus-id', 'group-name');
      focusTargets['group-name'] = input;
      input.placeholder = '分组名称';
      input.setAttribute('aria-label', input.placeholder);
      input.value = edit.name;
      input.addEventListener('input', function () { edit.name = input.value; });
      form.appendChild(input);
      var submit = appendMarketText(form, 'lie-add-submit', '保存分组', 'button');
      submit.type = 'submit';
      form.appendChild(panelButton('取消', 'lie-btn', function () { state.groupEdit = null; renderPanel(); }));
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        edit.name = input.value;
        var name = normalizeGroupName(edit.name);
        if (!name || state.groups.some(function (g) { return g.name === name && g.id !== edit.id; })) {
          showToast(name ? '已有同名分组' : '请输入分组名称');
          return;
        }
        var next = state.groups.slice();
        var index = next.findIndex(function (g) { return g.id === edit.id; });
        var id = edit.id;
        if (index === -1) id = mergeFavoriteGroup(next, name, []);
        else next[index] = { id: id, name: name, keys: next[index].keys };
        if (!commitGroups(next)) return;
        state.favoriteGroupId = id;
        state.groupEdit = null;
        renderPanel();
      });
    }

    function filterFavoriteItems(items, query, group) {
      if (!query.trim()) return items;
      if (group) return items.filter(function (item) { return matchEmojiQuery(item, query, [group.name]); });
      var namesByKey = new Map();
      state.groups.forEach(function (group) {
        group.keys.forEach(function (key) {
          if (!namesByKey.has(key)) namesByKey.set(key, []);
          namesByKey.get(key).push(group.name);
        });
      });
      return items.filter(function (item) { return matchEmojiQuery(item, query, namesByKey.get(item.key)); });
    }

    function renderGroupStrip(groups, activeId, select, favorites) {
      var strip = appendMarketText(panelEl, 'lie-groups', '');
      strip.setAttribute('aria-label', favorites ? '我的分组' : '词库分组');
      var active;
      [{ id: '', name: '全部' }].concat(groups).forEach(function (group) {
        var items = favorites && group.keys;
        var pick = panelButton(items ? group.name + ' (' + items.length + ')' : group.name, 'lie-group', function () {
          select(group.id);
        });
        if (items) {
          pick.title = pick.textContent;
          var firstKey = items.find(function (key) {
            var item = favorites.get(key);
            return item && (item.imageKey || (state.remotePreview && item.imageUrl));
          });
          if (firstKey) pick.insertBefore(createImgNode(favorites.get(firstKey), null, ''), pick.firstChild);
        } else if (group.count != null) pick.title = group.name + ' (' + group.count + ')';
        if (group.id === activeId) active = pick;
        pick.setAttribute('data-active', String(group.id === activeId));
        strip.appendChild(pick);
        if (group.id) groupButtons.push(pick);
      });
      strip.addEventListener('scroll', function () { updateGroupFade(strip); });
      setTimeout(function () {
        if (active && active.scrollIntoView) active.scrollIntoView({ inline: 'center', block: 'nearest' });
        updateGroupFade(strip);
      }, 0);
      return strip;
    }

    function renderCatalogBody() {
      var cat = getActiveCatalog();
      var sources = appendMarketText(panelEl, 'lie-sources', '');
      var all = panelButton('全部词库', 'lie-source', function () {
        state.allCatalogs = true;
        state.activeGroupId = '';
        state.shownLimit = PAGE_SIZE;
        renderPanel();
      });
      all.setAttribute('data-active', String(state.allCatalogs));
      sources.appendChild(all);
      state.catalogs.forEach(function (c) {
        var btn = panelButton('', 'lie-source', function () {
          if (!state.allCatalogs && state.activeCatalogId === c.id) return;
          state.allCatalogs = false;
          state.activeCatalogId = c.id;
          state.activeGroupId = '';
          state.shownLimit = PAGE_SIZE;
          renderPanel();
        });
        btn.setAttribute('data-active', String(!state.allCatalogs && c === cat));
        btn.title = c.name + ' (' + c.items.length + ')';
        appendMarketText(btn, '', c.name, 'span');
        appendMarketText(btn, 'lie-source-count', String(c.items.length), 'span');
        sources.appendChild(btn);
      });
      if (state.allCatalogs) {
        var results = allCatalogMatches(state.query);
        appendMarketText(panelEl, 'lie-meta lie-hint', '已装词库 + 收藏 / 我的分组 · 共 ' + results.length + ' 项');
        if (results.length) renderEmojiGrid(results, false, true);
        else appendMarketText(panelEl, 'lie-empty', '没有匹配的表情');
        return;
      }
      if (!cat) {
        appendMarketText(panelEl, 'lie-empty', '暂无已装词库，可在「市场」安装或从「收藏」导入');
        return;
      }
      if (state.installedCatalogs.includes(cat)) {
        var tools = appendMarketText(panelEl, 'lie-market-tools', '');
        tools.appendChild(panelButton('卸载词库', 'lie-btn', async function () {
          await setInstalledCatalog(cat.id, null);
          showToast('已卸载词库');
        }));
      }
      renderCatalogGrid(cat, false);
    }

    function allCatalogMatches(query) {
      var inline = new Map();
      var stickers = new Map();
      var favorites = new Map(filterFavoriteItems(state.favorites, query).map(function (item) { return [item.key, item]; }));
      state.catalogs.forEach(function (cat) {
        var items = cat.kind === 'inline' ? inline : stickers;
        cat.items.forEach(function (item) {
          var key = cat.kind === 'inline' ? item.key : item.imageKey || item.imageUrl;
          if (!key || items.has(key)) return;
          if (matchEmojiQuery(item, query, [cat.name])) items.set(key, { item: item, catalog: cat });
          else if (items === inline && favorites.has(key)) items.set(key, { item: favorites.get(key) });
        });
      });
      favorites.forEach(function (item, key) { if (!inline.has(key)) inline.set(key, { item: item }); });
      return Array.from(inline.values()).concat(Array.from(stickers.values()));
    }

    function renderCatalogGrid(cat, preview) {
      if (cat.groups.length) renderGroupStrip(cat.groups, state.activeGroupId, function (id) {
        state.activeGroupId = id;
        state.shownLimit = PAGE_SIZE;
        renderPanel();
      });
      var query = preview ? state.marketPreview.query : state.query;
      var matched = filterCatalogItems(cat, state.activeGroupId, query);
      var isInline = cat.kind === 'inline';
      var meta = appendMarketText(panelEl, 'lie-meta', '');
      appendMarketText(meta, 'lie-hint', query.trim() ? '共 ' + matched.length + ' 个结果' :
        isInline ? '点击直接插入 · 点星标收藏' : '点击复制贴纸图片 · ⌘V 粘贴发送', 'span');
      if (isInline && (state.activeGroupId || (preview && cat.groups.length === 1)) && matched.length) {
        meta.appendChild(panelButton('收藏本组 (' + matched.length + ')', 'lie-batch', function () {
          var res = mergeFavorites(state.favorites, matched);
          state.favorites = res.items;
          saveFavoritesToStorage();
          backfillFavoritesMetadata(matched.map(function (item) { return item.key; }));
          showToast(res.added ? '已收藏 ' + res.added + ' 个表情' : '本组表情已全部在收藏中');
          renderPanel();
        }));
      }
      if (matched.length) renderEmojiGrid(matched.map(function (item) { return { item: item, catalog: cat }; }), false, true);
      else appendMarketText(panelEl, 'lie-empty', '没有匹配的表情');
    }

    function renderMembership(cell, item) {
      if (!state.groups.length) return;
      var select = document.createElement('select');
      select.className = 'lie-membership';
      select.setAttribute('aria-label', '调整「' + item.label + '」的分组');
      appendMarketText(select, '', '归组…', 'option').value = '';
      state.groups.forEach(function (group) {
        appendMarketText(select, '', (group.keys.includes(item.key) ? '移出 ' : '加入 ') + group.name, 'option').value = group.id;
      });
      select.addEventListener('change', function () {
        var group = state.groups.find(function (g) { return g.id === select.value; });
        if (!group) return;
        var removing = group.keys.includes(item.key);
        var keys = removing ? group.keys.filter(function (key) { return key !== item.key; }) : group.keys.concat(item.key);
        var next = state.groups.map(function (g) { return g.id === group.id ? { id: g.id, name: g.name, keys: keys } : g; });
        if (!commitGroups(next)) { select.value = ''; return; }
        showToast((removing ? '已移出「' : '已加入「') + group.name + '」');
        renderPanel();
      });
      cell.appendChild(select);
    }

    function renderEmojiGrid(results, editing, paginate) {
      var scroll = appendMarketText(panelEl, 'lie-scroll', '');
      gridScroll = scroll;
      gridTotal = results.length;
      var limit = paginate ? Math.min(results.length, state.shownLimit) : results.length;
      var favSet = favoriteKeySet();
      var grid;
      var columns;
      results.slice(0, limit).forEach(function (entry, index) {
        var item = entry.item;
        var cat = entry.catalog;
        var sticker = cat && cat.kind === 'sticker-image';
        var width = sticker ? 4 : 5;
        if (columns !== width) {
          columns = width;
          grid = appendMarketText(scroll, sticker ? 'lie-grid lie-grid--stickers' : 'lie-grid', '');
        }
        var cell = appendMarketText(grid, 'lie-cell', '', 'span');
        var label = item.label || item.key;
        var img = createImgNode(item, cat, label);
        var action = function () {
          if (sticker) copyStickerImage(item, cat, img.tagName === 'IMG' ? img : null);
          else if (!editing) insertInlineEmoji(item);
        };
        var pick = panelButton('', sticker ? 'lie-sticker' : 'lie-pick', function () {
          updateGridFocus(index);
          action();
        });
        pick.disabled = editing;
        pick.title = label;
        pick.addEventListener('focus', function () { updateGridFocus(index); });
        appendMarketText(pick, sticker ? 'lie-sticker-media' : 'lie-media', '', 'span').appendChild(img);
        appendMarketText(pick, 'lie-label', label, 'span');
        cell.appendChild(pick);
        gridEntries.push({ cell: cell, item: item, action: action, columns: width });
        if (sticker || !item.key) return;
        cell.addEventListener('contextmenu', function (e) {
          e.preventDefault();
          e.stopPropagation();
          updateGridFocus(index);
          toggleFavorite(item);
        });
        if (editing) {
          var remove = panelButton('×', 'lie-remove', function (e) {
            e.stopPropagation();
            if (removeFavorite(item.key)) renderPanel();
          });
          remove.title = '移除收藏';
          cell.appendChild(remove);
          renderMembership(cell, item);
        } else if (state.view !== 'favorites') {
          var starred = Boolean(favSet[item.key]);
          var star = panelButton(starred ? '★' : '☆', 'lie-star', function (e) {
            e.stopPropagation();
            toggleFavorite(item);
          });
          star.title = starred ? '取消收藏' : '加入收藏';
          star.setAttribute('data-starred', String(starred));
          cell.appendChild(star);
        }
      });
      if (limit < results.length) {
        var more = appendMarketText(scroll, 'lie-more-wrap', '');
        more.appendChild(panelButton('加载更多（' + limit + '/' + results.length + '）', 'lie-more', function () {
          state.shownLimit += PAGE_SIZE;
          renderPanel();
        }));
      }
    }

    // Market names, labels and messages use textContent, never HTML interpolation.
    function appendMarketText(parent, className, text, tag) {
      var element = document.createElement(tag || 'div');
      element.className = className;
      element.textContent = text;
      parent.appendChild(element);
      return element;
    }

    function renderMarketBody() {
      var tools = document.createElement('div');
      tools.className = 'lie-market-tools';
      panelEl.appendChild(tools);
      var preview = state.marketPreview;
      if (preview) {
        tools.appendChild(panelButton('← 返回市场', 'lie-btn', function () {
          state.marketPreview = null;
          state.activeGroupId = '';
          state.shownLimit = PAGE_SIZE;
          renderPanel();
        }));
        appendMarketText(tools, 'lie-hint', preview.pack.name, 'strong');
        if (preview.catalog) {
          tools.appendChild(marketInstallButton(preview.pack));
          renderCatalogGrid(preview.catalog, true);
        } else {
          appendMarketText(panelEl, 'lie-empty', preview.error || '正在加载词库…');
        }
        return;
      }

      tools.appendChild(panelButton('刷新', 'lie-btn', function () {
        state.marketMessage = '';
        refreshMarkets(true);
        renderPanel();
      }));
      tools.appendChild(panelButton(state.marketForm ? '收起' : '+ 订阅链接', 'lie-btn', function () {
        state.marketForm = !state.marketForm;
        state.marketMessage = '';
        renderPanel();
      }));
      appendMarketText(tools, 'lie-hint', state.marketMessage || (registryRequests.size ? '正在加载市场…' : probePending.size ? '正在检测当前账号可用表情包…' : ''))
        .setAttribute('role', 'status');
      if (state.marketForm) renderMarketForm();

      var sources = document.createElement('div');
      sources.className = 'lie-sources';
      function sourceChip(url, label) {
        var chip = panelButton(label, 'lie-source', function () {
          state.activeMarket = url;
          state.shownLimit = PAGE_SIZE;
          renderPanel();
        });
        chip.setAttribute('data-active', String(state.activeMarket === url));
        return chip;
      }
      sources.appendChild(sourceChip('', '全部市场'));
      var q = state.marketQuery.trim().toLowerCase();
      var packs = [];
      var errors = [];
      state.markets.forEach(function (source) {
        var entry = registries.get(source.url) || {};
        var registry = entry.registry;
        var label = source.name || (registry && registry.name) || new URL(source.url).hostname;
        var wrap = document.createElement('div');
        wrap.className = 'lie-market-source';
        wrap.setAttribute('data-active', String(state.activeMarket === source.url));
        var chip = sourceChip(source.url, label);
        chip.title = source.url;
        wrap.appendChild(chip);
        var copy = panelButton('', 'lie-btn', async function () {
          try { await navigator.clipboard.writeText(source.url); showToast('已复制市场链接'); }
          catch (e) { showToast('复制失败，请检查剪贴板权限'); }
        });
        copy.innerHTML = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="5" y="5" width="8" height="8" rx="1.5"/><path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v6A1.5 1.5 0 0 0 3.5 11H5"/></svg>';
        copy.title = '复制市场链接';
        copy.setAttribute('aria-label', '复制 ' + label + ' 链接');
        wrap.appendChild(copy);
        if (!source.builtin) {
          var remove = panelButton('×', 'lie-btn', function () {
            subscriptions = subscriptions.filter(function (it) { return it.url !== source.url; });
            if (configuredMarkets.some(function (it) { return it && resolvePackUrl(it.url) === source.url; })) {
              subscriptions.push({ url: source.url, removed: true });
            }
            writeStorage(MARKET_STORAGE_KEY, subscriptions);
            syncMarketSources();
            renderPanel();
          });
          remove.setAttribute('aria-label', '移除 ' + label);
          wrap.appendChild(remove);
        }
        sources.appendChild(wrap);
        if (state.activeMarket && state.activeMarket !== source.url) return;
        if (entry.error && !registryRequests.has(source.url)) errors.push(label + '：' + entry.error);
        if (registry) registry.packs.forEach(function (pack) {
          if (!isPackPermitted(pack)) return;
          if (matchEmojiQuery(pack, q, [pack.description].concat(pack.tags)) ||
            (q && [pack.name, pack.description].concat(pack.tags).join(' ').toLowerCase().includes(q))) packs.push(pack);
        });
      });
      panelEl.appendChild(sources);
      var scroll = document.createElement('div');
      scroll.className = 'lie-scroll';
      errors.forEach(function (error) { appendMarketText(scroll, 'lie-hint lie-error', error).title = error; });
      if (!packs.length) appendMarketText(scroll, 'lie-empty', registryRequests.size ? '正在加载索引…' : '没有匹配的市场词库');
      packs.slice(0, state.shownLimit).forEach(function (pack) { scroll.appendChild(renderPackCard(pack)); });
      if (packs.length > state.shownLimit) {
        var more = document.createElement('div');
        more.className = 'lie-more-wrap';
        more.appendChild(panelButton('加载更多（' + state.shownLimit + '/' + packs.length + '）', 'lie-more', function () {
          state.shownLimit += PAGE_SIZE;
          renderPanel();
        }));
        scroll.appendChild(more);
      }
      panelEl.appendChild(scroll);
    }

    function renderMarketForm() {
      var form = document.createElement('form');
      form.className = 'lie-add-form';
      var input = document.createElement('input');
      input.className = 'lie-add-input';
      input.setAttribute('data-focus-id', 'market-url');
      focusTargets['market-url'] = input;
      input.placeholder = 'https://…/registry.json 或词库 JSON';
      input.setAttribute('aria-label', '市场或词库链接');
      input.value = state.marketInput;
      input.addEventListener('input', function () { state.marketInput = input.value; });
      var submit = document.createElement('button');
      submit.type = 'submit';
      submit.className = 'lie-add-submit';
      submit.textContent = marketBusy ? '验证中…' : '订阅';
      submit.disabled = marketBusy;
      input.disabled = marketBusy;
      form.appendChild(input);
      form.appendChild(submit);
      form.addEventListener('submit', async function (e) {
        e.preventDefault();
        if (marketBusy) return;
        var url = resolvePackUrl(input.value);
        if (!url) { showToast('请输入有效的 HTTPS 市场或词库链接'); return; }
        if (registryRequests.has(url)) { showToast('正在加载该市场，请稍后再试'); return; }
        marketBusy = true;
        state.marketMessage = '';
        renderPanel();
        try {
          var source = state.markets.find(function (it) { return it.url === url; }) || { url: url };
          var registry = await fetchRegistry(source, true);
          registries.set(url, { registry: registry });
          probeEmojiKeys(collectProbeKeys(registry));
          if (!source.builtin) {
            subscriptions = subscriptions.filter(function (it) { return it.url !== url; });
            subscriptions.push({ url: url, name: source.name || registry.name });
            writeStorage(MARKET_STORAGE_KEY, subscriptions);
          }
          state.activeMarket = url;
          state.marketForm = false;
          state.marketInput = '';
          state.marketQuery = '';
          state.shownLimit = PAGE_SIZE;
          syncMarketSources();
          showToast('订阅成功');
        } catch (err) {
          state.marketMessage = err.message;
          showToast(err.message);
        } finally {
          marketBusy = false;
          renderMarketIfOpen();
        }
      });
      panelEl.appendChild(form);
    }

    function marketInstallButton(pack) {
      var installed = state.catalogs.find(function (cat) { return cat.id === pack.id; });
      var local = installed && !installed._marketInstalled;
      var button = panelButton(installing.has(pack.id) ? '处理中…' : installed ? '已装' : '安装', 'lie-btn', async function (e) {
        e.stopPropagation();
        if (installing.has(pack.id)) return;
        installing.add(pack.id);
        renderMarketIfOpen();
        try {
          await installedReady;
          var current = state.catalogs.find(function (cat) { return cat.id === pack.id; });
          if (current && !current._marketInstalled) return;
          await setInstalledCatalog(pack.id, current ? null : await loadMarketPack(pack), true);
          showToast(current ? '已卸载词库' : '已安装到「已装词库」');
        } catch (err) { showToast(err.message); }
        finally { installing.delete(pack.id); renderMarketIfOpen(); }
      });
      button.disabled = Boolean(local) || installing.has(pack.id);
      button.title = local ? '本地已有同 ID 词库' : installed ? '点击卸载词库' : '安装词库';
      if (installed) button.setAttribute('data-done', 'true');
      return button;
    }

    function renderPackCard(pack) {
      var card = document.createElement('div');
      card.className = 'lie-pack';
      async function open() {
        var preview = { pack: pack, query: '' };
        state.marketForm = false;
        state.marketPreview = preview;
        state.activeGroupId = '';
        state.shownLimit = PAGE_SIZE;
        renderPanel();
        try { preview.catalog = await loadMarketPack(pack); }
        catch (err) { preview.error = err.message; }
        if (state.marketPreview === preview) renderMarketIfOpen();
      }
      card.addEventListener('click', open);
      if (pack.coverUrl && state.remotePreview) {
        var image = createImgNode({ imageUrl: pack.coverUrl }, { _marketMedia: true }, '');
        image.className = 'lie-pack-cover';
        card.appendChild(image);
      } else appendMarketText(card, 'lie-pack-cover', '✦', 'span');
      var info = appendMarketText(card, 'lie-pack-info', '');
      appendMarketText(info, 'lie-pack-title', pack.name, 'strong').title = pack.name;
      appendMarketText(info, 'lie-pack-badge', pack.kind === 'inline' ? '行内' : '贴纸', 'span');
      if (pack.scope === 'tenant') {
        appendMarketText(info, 'lie-pack-badge', (pack.probeKeys && pack.probeKeys.length) ? '本租户可用' : '同租户', 'span');
      }
      if (pack.count != null) appendMarketText(info, 'lie-pack-badge', pack.count + ' 项', 'span');
      if (pack.description) appendMarketText(info, 'lie-hint', pack.description).title = pack.description;
      var actions = appendMarketText(card, 'lie-actions', '');
      actions.appendChild(panelButton('预览/发送', 'lie-btn', function (e) { e.stopPropagation(); open(); }));
      actions.appendChild(marketInstallButton(pack));
      return card;
    }

    function escapeHtml(s) {
      return String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    // ---------- Data loading (gzipped embedded bundle + live file hot-reload) ----------
    function syncDebugHandle() {
      try {
        var total = 0;
        for (var i = 0; i < state.catalogs.length; i++) total += state.catalogs[i].items.length;
        var api = window.__LARK_INLINE_EMOJI__ || {};
        api.version = VERSION;
        api.state = state;
        api.favoritesCount = state.favorites.length;
        api.catalogsCount = state.catalogs.length;
        api.totalCatalogItems = total;
        api.liveLoaded = state.liveApplied;
        api.liveStamp = state.liveStampSeen;
        api.lastLiveError = state.lastLiveError;
        api.lastProbeError = state.lastProbeError;
        api.probeCache = probeCache;
        api.open = openOverlay;
        api.close = closeOverlay;
        window.__LARK_INLINE_EMOJI__ = api;
      } catch (e) {}
    }

    function applyBundleData(data, seedDigest, isLive) {
      if (!data || typeof data !== 'object') return;
      if (!isLive && state.liveApplied) return;
      if (isLive) state.liveApplied = true;
      if (Array.isArray(data.markets)) {
        configuredMarkets = data.markets;
        syncMarketSources();
      }
      if (Array.isArray(data.catalogs)) {
        var expanded = [];
        for (var i = 0; i < data.catalogs.length; i++) {
          var c = expandCatalog(data.catalogs[i]);
          if (c) expanded.push(c);
        }
        state.localCatalogs = expanded;
        mergeInstalledCatalogs();
      }
      if (Array.isArray(data.favorites) && data.favorites.length > 0) {
        var prevDigest = '';
        try {
          prevDigest = window.localStorage.getItem(SEED_DIGEST_KEY) || '';
        } catch (e) {}
        if (!state.favorites.length || (seedDigest && seedDigest !== prevDigest)) {
          var merged = mergeFavorites(state.favorites, data.favorites);
          state.favorites = merged.items;
          saveFavoritesToStorage();
          if (seedDigest) {
            try {
              window.localStorage.setItem(SEED_DIGEST_KEY, seedDigest);
            } catch (e) {}
          }
        }
      }
      syncDebugHandle();
      backfillFavoritesMetadata();
      if (state.open) renderPanel();
    }

    function decodeGzipBase64(b64) {
      var bin = window.atob(b64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      if (typeof window.DecompressionStream === 'function') {
        var stream = new window.Blob([bytes]).stream().pipeThrough(new window.DecompressionStream('gzip'));
        return new window.Response(stream).text();
      }
      return Promise.reject(new Error('DecompressionStream unavailable'));
    }

    function bootData() {
      state.favorites = loadFavoritesFromStorage();
      state.groups = normalizeFavoriteGroups(readStorage(GROUPS_LS_KEY));
      var recent = readStorage(RECENT_LS_KEY);
      if (Array.isArray(recent)) {
        var byKey = new Map();
        for (var row of recent) {
          var item = normalizeRecent(row);
          if (item && !byKey.has(item.key)) byKey.set(item.key, item);
          if (byKey.size === RECENT_LIMIT) break;
        }
        state.recent = Array.from(byKey.values());
      }
      state.remotePreview = readStorage(REMOTE_PREVIEW_LS_KEY) !== false;
      var markets = window.__LARK_INLINE_EMOJI_MARKETS__;
      configuredMarkets = Array.isArray(markets) ? markets : [];
      var savedMarkets = readStorage(MARKET_STORAGE_KEY);
      subscriptions = Array.isArray(savedMarkets) ? savedMarkets.filter(Boolean) : [];
      syncMarketSources();
      installedReady = marketStorage('installed', 'catalogs').then(function (saved) {
        state.installedCatalogs = Array.isArray(saved) ? saved : [];
        mergeInstalledCatalogs();
        if (state.open && state.view !== 'favorites') renderPanel();
      });
      syncDebugHandle();
      backfillFavoritesMetadata();
      var b64 = window.__LARK_INLINE_EMOJI_DATA_GZ__;
      if (b64) {
        decodeGzipBase64(b64)
          .then(function (txt) {
            applyBundleData(JSON.parse(txt), 'embedded:' + b64.slice(0, 24), false);
          })
          .catch(function () {})
          .finally(function () {
            try {
              window.__LARK_INLINE_EMOJI_DATA_GZ__ = null;
            } catch (e) {}
            startLivePolling();
          });
        return;
      }
      if (window.__LARK_INLINE_EMOJI_DATA__) {
        applyBundleData(window.__LARK_INLINE_EMOJI_DATA__, 'direct', false);
      }
      startLivePolling();
    }

    function startLivePolling() {
      var liveUrl = window.__LARK_INLINE_EMOJI_LIVE_URL__ || '';
      var stampUrl = window.__LARK_INLINE_EMOJI_STAMP_URL__ || '';
      if (!liveUrl || !stampUrl) return;
      function poll(force) {
        if (state.liveInFlight) return;
        try {
          if (!force && document.visibilityState === 'hidden') return;
        } catch (e) {}
        state.liveInFlight = true;
        var sep = stampUrl.indexOf('?') === -1 ? '?' : '&';
        fetch(stampUrl + sep + '_t=' + Date.now(), { cache: 'no-store' })
          .then(function (r) {
            if (!r.ok) throw new Error('stamp ' + r.status);
            return r.text();
          })
          .then(function (stamp) {
            var s = String(stamp || '').trim();
            if (!s || (!force && s === state.liveStampSeen)) return;
            var sep2 = liveUrl.indexOf('?') === -1 ? '?' : '&';
            return fetch(liveUrl + sep2 + '_t=' + Date.now(), { cache: 'no-store' })
              .then(function (r) {
                if (!r.ok) throw new Error('live ' + r.status);
                return r.json();
              })
              .then(function (obj) {
                state.liveStampSeen = s;
                state.lastLiveError = '';
                applyBundleData(obj, 'live:' + s, true);
              });
          })
          .catch(function (err) {
            state.lastLiveError = err && err.message ? err.message : String(err || 'fetch failed');
            syncDebugHandle();
          })
          .finally(function () {
            state.liveInFlight = false;
          });
      }
      poll(true);
      setInterval(function () {
        poll(false);
      }, LIVE_POLL_MS);
    }

    // ---------- Global listeners (panel tracker, hotkey, message quick-save) ----------
    function extractMetaFromFiber(el) {
      var out = { key: '', imageKey: '', label: '' };
      var node = fiberOf(el);
      var depth = 0;
      while (node && depth < 12) {
        var sn = node.stateNode;
        if (sn && typeof sn === 'object' && !sn.nodeType && sn.state) {
          var sk = String(sn.state.imageKey || '').trim();
          if (!out.imageKey && sk && SAFE_IMAGE_KEY.test(sk) && IMAGE_ASSET_KEY.test(sk)) out.imageKey = sk;
        }
        var mp = node.memoizedProps;
        if (mp && typeof mp === 'object') {
          var mk = String(mp.emojiKey || mp.code || '').trim();
          if (!out.key && mk && INLINE_KEY.test(mk) && !IMAGE_ASSET_KEY.test(mk)) out.key = mk;
          var mik = String((mp.emoji && mp.emoji.imageKey) || mp.imageKey || '').trim();
          if (!out.imageKey && mik && SAFE_IMAGE_KEY.test(mik) && IMAGE_ASSET_KEY.test(mik)) out.imageKey = mik;
          var ml = cleanLabel((mp.emoji && mp.emoji.text) || mp.text || mp.alt || '');
          if (!out.label && ml) out.label = ml;
        }
        if (out.key && out.imageKey) break;
        node = node.return;
        depth++;
      }
      return out;
    }

    function extractEmojiFromElement(target) {
      if (!target || !target.closest) return null;
      var copyEl = target.closest('[data-lark-emoji-key]');
      var wrapper = target.closest('.larkw-emoji__wrapper');
      if (!copyEl && wrapper && typeof wrapper.querySelector === 'function') {
        copyEl = wrapper.querySelector('[data-lark-emoji-key]');
      }
      if (!copyEl && !wrapper) return null;
      var fiberMeta = extractMetaFromFiber(wrapper || copyEl || target);
      var key = String(
        (copyEl && copyEl.getAttribute('data-lark-emoji-key')) ||
        (wrapper && wrapper.id && INLINE_KEY.test(wrapper.id) && !IMAGE_ASSET_KEY.test(wrapper.id) ? wrapper.id : '') ||
        fiberMeta.key ||
        ''
      ).trim();
      if (!key || IMAGE_ASSET_KEY.test(key)) return null;
      var img = target.tagName === 'IMG'
        ? target
        : (wrapper && typeof wrapper.querySelector === 'function' && wrapper.querySelector('img')) ||
          (copyEl && typeof copyEl.querySelector === 'function' && copyEl.querySelector('img')) ||
          (copyEl && copyEl.parentElement && typeof copyEl.parentElement.querySelector === 'function' && copyEl.parentElement.querySelector('img')) ||
          null;
      var label = cleanLabel(
        (copyEl && (copyEl.getAttribute('title') || copyEl.getAttribute('aria-label') || copyEl.textContent)) ||
        (img && (img.getAttribute('alt') || img.getAttribute('title'))) ||
        (wrapper && wrapper.getAttribute('title')) ||
        fiberMeta.label ||
        key
      );
      var imageKey = extractImageKeyFromSrc((img && (img.getAttribute('src') || img.currentSrc)) || '') ||
        fiberMeta.imageKey ||
        findImageKeyInCatalogs(key) ||
        '';
      return { key: key, label: label || key, imageKey: imageKey };
    }

    function handlePanelKey(e) {
      var key = String(e.key || '').toLowerCase();
      var inside = panelEl.contains(e.target) || panelEl.contains(document.activeElement);
      if (!inside && key !== 'escape') return;
      var entry = gridEntries[focusedIndex];
      var deltas = entry && { arrowup: -entry.columns, arrowdown: entry.columns, arrowleft: -1, arrowright: 1 };
      var target = panelEl.contains(e.target) ? e.target : document.activeElement;
      var formInput = target && (!target.classList || !target.classList.contains('lie-search')) &&
        /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
      var action;
      if (key === 'escape') {
        action = function () {
          if (!inside) { closeOverlay(); return; }
          if (state.addingOpen) state.addingOpen = false;
          else if (state.groupEdit) state.groupEdit = null;
          else if (state.marketPreview && state.view === 'market') {
            state.marketPreview = null;
            state.activeGroupId = '';
            state.shownLimit = PAGE_SIZE;
          } else if (state.marketForm && state.view === 'market') state.marketForm = false;
          else if (state.settingsOpen) state.settingsOpen = false;
          else { closeOverlay(); return; }
          renderPanel();
          var search = panelEl.querySelector('.lie-search');
          if (search) search.focus();
        };
      } else if ((isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && !e.shiftKey) {
        if (/^[1-9]$/.test(key) && groupButtons[Number(key) - 1]) {
          action = function () { groupButtons[Number(key) - 1].click(); };
        } else if (key === 'd' && entry && entry.item.key) action = function () { toggleFavorite(entry.item); };
        else if (key === 'i') action = toggleImport;
        else if (key === 'r') action = retryPreviews;
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && entry && !formInput) {
        if (key === 'enter' && !state.editing && !(target && target.tagName === 'BUTTON' && target.classList &&
          !target.classList.contains('lie-pick') && !target.classList.contains('lie-sticker'))) {
          action = function () {
            entry.action();
            if (state.open && !panelEl.contains(document.activeElement)) (panelEl.querySelector('.lie-search') || panelEl).focus();
          };
        }
        else if (Object.prototype.hasOwnProperty.call(deltas, key)) {
          action = function () {
            var next = Math.max(0, Math.min(focusedIndex + deltas[key], gridTotal - 1));
            if (next >= gridEntries.length) {
              state.shownLimit += PAGE_SIZE;
              renderPanel();
            }
            updateGridFocus(next, true);
          };
        }
      }
      if (action) {
        e.preventDefault();
        e.stopPropagation();
        action();
      }
    }

    function attachListeners() {
      // Track active chat editor whenever user focuses a chat composer
      document.addEventListener(
        'focusin',
        function (e) {
          var t = e.target;
          if (t && t.closest) {
            var root = t.closest('.lark__editor--chat .editor-kit-container') || t.closest('.editor-kit-container');
            if (root) {
              var ed = findEditorFromEl(root);
              if (ed) state.lastEditor = ed;
            }
          }
        },
        true
      );

      // Hotkey: Alt+Shift+E toggles overlay; Escape closes overlay
      document.addEventListener(
        'keydown',
        function (e) {
          if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
          var key = String(e.key || '').toLowerCase();
          if ((key === 'escape' || key === 'esc' || e.keyCode === 27) && quickSaveEl && quickSaveEl.classList.contains('lie-show')) hideQuickSave();
          if (e.altKey && e.shiftKey && (e.code === 'KeyE' || e.key === 'E' || e.key === 'e')) {
            e.preventDefault();
            e.stopPropagation();
            if (state.open) closeOverlay();
            else {
              openOverlay();
              (panelEl.querySelector('.lie-search') || panelEl).focus();
            }
          } else if (state.open) handlePanelKey(e);
        },
        true
      );

      // Click outside closes overlay & quick-save pill
      document.addEventListener(
        'mousedown',
        function (e) {
          if (quickSaveEl && quickSaveEl.classList.contains('lie-show') && !quickSaveEl.contains(e.target)) {
            hideQuickSave();
          }
          if (state.open && panelEl && !panelEl.contains(e.target) && (!fabEl || !fabEl.contains(e.target))) {
            closeOverlay();
          }
        },
        true
      );

      // Right-click on any rendered inline emoji in chat offers 1-click quick-save pill
      document.addEventListener(
        'contextmenu',
        function (e) {
          if (panelEl && panelEl.contains(e.target)) return;
          var item = extractEmojiFromElement(e.target);
          if (item) {
            showQuickSave(item, e.clientX, e.clientY);
          }
        },
        true
      );

      document.addEventListener('scroll', function (e) {
        if (!quickSaveEl || !quickSaveEl.classList.contains('lie-show')) return;
        var t = e && e.target;
        if (quickSaveInPortal(t)) return;
        if (t && t.closest && t.closest(NATIVE_MENU_SELECTOR)) return;
        hideQuickSave();
      }, true);

      // Periodic lightweight sync with native .emoji-panel visibility & position
      function tick() {
        var nativePanel = findNativeEmojiPanel();
        if (nativePanel) {
          state.lastPanel = nativePanel;
          ensurePortal();
          syncTheme();
          if (state.open) {
            bringPortalToFront(false);
            positionOverlay();
          } else {
            positionFab(nativePanel);
          }
        } else {
          if (fabEl) fabEl.classList.remove('lie-show');
        }
      }

      if (!TEST_MODE) {
        setInterval(tick, 220);
        window.addEventListener('resize', tick);
      }
      return { tick: tick };
    }

    function start() {
      ensurePortal();
      bootData();
      var ctrl = attachListeners();
      window.__LARK_INLINE_EMOJI__ = {
        version: VERSION,
        state: state,
        open: openOverlay,
        close: closeOverlay,
        tick: ctrl.tick,
        insertInlineEmoji: insertInlineEmoji,
        parseKeysInput: parseKeysInput,
        mergeFavorites: mergeFavorites,
        expandCatalog: expandCatalog,
        filterCatalogItems: filterCatalogItems,
        resolveImageUrls: resolveImageUrls,
        applyBundleData: applyBundleData,
        renderPanel: renderPanel,
      };
      syncDebugHandle();
    }

    window.__LARK_INLINE_EMOJI_UTILS__ = {
      parseEmojiImportInput: parseEmojiImportInput,
      matchEmojiQuery: matchEmojiQuery,
      normalizeRemoteCatalog: normalizeRemoteCatalog,
      parseMarketRegistry: parseMarketRegistry,
      resolvePackUrl: resolvePackUrl,
    };
    if (TEST_MODE) {
      window.__testHooks = {
        computeQuickSaveRect: computeQuickSaveRect,
        findNativeContextMenu: findNativeContextMenu,
      };
      window.__LARK_INLINE_EMOJI_START__ = start;
      Object.assign(window.__LARK_INLINE_EMOJI_UTILS__, {
        cleanLabel: cleanLabel,
        parseKeysInput: parseKeysInput,
        normalizeFavorite: normalizeFavorite,
        mergeFavorites: mergeFavorites,
        resolveImageUrls: resolveImageUrls,
        expandCatalog: expandCatalog,
        filterCatalogItems: filterCatalogItems,
        extractImageKeyFromSrc: extractImageKeyFromSrc,
        extractEmojiFromElement: extractEmojiFromElement,
        computeOverlayRect: computeOverlayRect,
      });
      return;
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
      start();
    }
  } catch (e) {
    try {
      console.error('[lark-inline-emoji] init failed', e);
    } catch (_) {}
  }
})();
