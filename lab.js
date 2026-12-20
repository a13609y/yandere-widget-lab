// ==UserScript==
// @Name         Konachan 动漫图小组件
// @Platform     Egern
// @Type         generic
// @Author       Cuttlefish
// @WebURL       https://konachan.com/
// @Version      1.0.0
// ==/UserScript==

/* ================================================================
 * Konachan 小组件（Moebooru 接口，免登录）
 *
 * 接口：https://konachan.com/post.json?tags=order:random+landscape+rating:s&limit=100
 *   order:random   必须放在标签串最前面，否则不生效
 *   rating:s       全年龄 / rating:q 擦边 / rating:e 工口；用 -rating:e 表示「不含工口」
 *   设置里空格分隔 = AND（全部命中）；逗号分隔 = OR（普通标签各加 ~，任意一个命中）
 *
 * 为什么用这个源：sample 图长边 1500px、通常 200~500KB，
 * 不压缩也够清晰、体积也压得住（Wallhaven 只有 432×243 的固定裁切缩略图）
 *
 * ── 环境变量（全部可选）────────────────────────────────────────
 * TAGS        标签：空格分隔 = 全部命中，逗号分隔 = 任意一个；留空 = 随机
 * RATIO_SMALL / MEDIUM / LARGE / XLARGE
 *             每个尺寸单独的画幅：跟随 / 方图 / 横图 / 竖图 / 不限（「跟随」= 用 RATIO_MODE）
 * MIN_W       原图短边下限（像素），低于它直接跳过                   默认 1024
 * COOLDOWN    换图间隔（分钟），0 = 每次刷新都换                      默认 30
 * SHOW_INFO   显示分辨率/评分                                        默认 false
 * DEBUG       调试角标                                               默认 false
 * ================================================================ */

const SCRIPT_VER = 'v8.5.7-lab';

// konachan 有两个域名：.net 是纯净镜像（只有 s），.com 才含 q/e。
// 勾了擦边/工口就自动换 .com，只勾全年龄就用 .net。
const HOSTS = {
  konachan: 'https://konachan.net/post.json',
  konachanR18: 'https://konachan.com/post.json'
};

const SITE_DOMAIN = {
  konachan: 'konachan.net',
  konachanR18: 'konachan.com'
};

// 洗牌袋按画幅分槽：sig 里有 ratioLabel，共用一份键会互相把对方的袋子冲掉
function bagKey(cfg) {
  return 'lab_yd_bag_' + ((cfg && cfg.ratioLabel) || 'any');
}

const K = {
  cache: 'lab_yd_cache_',    // + family｜lab_ 前缀，和正式版共用设备时不串味
  pool: 'lab_yd_pool_',      // + ratioKey
  history: 'lab_yd_history',
  lastShow: 'lab_yd_lastshow_',  // + family
  retry: 'lab_yd_retry_v842',
  bad: 'lab_yd_bad_v841',  // 不继承旧版可能由超时/5xx 误写的七天黑名单
  lastPrefetch: 'lab_yd_lastprefetch_',      // + ratioLabel｜上次机会式预补货的时间（10 分钟内不重复补）
  shown: 'lab_yd_shown',     // 最近展示过的图的元数据（回放用）
  seen: 'lab_yd_seen_v1'     // 看过集合（短哈希定长拼接串）；只回答「看过没有」，与 history/shown 职责分开
};

// Konachan 的标签全是英文（罗马字），中文直接查是 0 条。
// 这里放一张常用中文→标签的别名表，命中的会自动替换；没命中的原样发出去（然后再回退随机）
const TAG_ALIAS = {
  '初音': 'hatsune_miku', '初音未来': 'hatsune_miku', 'miku': 'hatsune_miku',
  '天空': 'sky', '蓝天': 'sky', '云': 'clouds', '白云': 'clouds',
  '风景': 'scenery', '景色': 'scenery', '山': 'mountain', '瀑布': 'waterfall',
  '少女': 'girl', '女孩': 'girl', '妹子': 'girl',
  '猫耳': 'cat_ears', '猫娘': 'catgirl', '兽耳': 'animal_ears', '尾巴': 'tail',
  '泳装': 'swimsuit', '泳衣': 'swimsuit', '比基尼': 'bikini', '泳池': 'swimming_pool',
  '女仆': 'maid', '和服': 'kimono', '浴衣': 'yukata', '制服': 'uniform', '水手服': 'serafuku', '校服': 'school_uniform',
  '樱花': 'cherry_blossoms', '花': 'flower', '花朵': 'flower',
  '黑丝': 'black_pantyhose', '白丝': 'white_pantyhose', '丝袜': 'pantyhose',
  '长发': 'long_hair', '短发': 'short_hair', '双马尾': 'twintails', '马尾': 'ponytail',
  '眼镜': 'glasses', '帽子': 'hat', '翅膀': 'wings', '尾巴尖': 'tail',
  '剑': 'sword', '刀': 'katana', '枪': 'gun', '机甲': 'mecha',
  '魔法': 'magic', '魔法少女': 'mahou_shoujo', '天使': 'angel', '恶魔': 'demon', '精灵': 'elf',
  '海': 'ocean', '海边': 'beach', '水': 'water', '湖': 'lake',
  '夜晚': 'night', '夜景': 'night', '星空': 'starry_sky', '月亮': 'moon',
  '雨': 'rain', '雪': 'snow', '秋天': 'autumn', '夏天': 'summer', '冬天': 'winter', '春天': 'spring',
  '烟花': 'fireworks', '花火': 'fireworks', '灯笼': 'lantern',
  '睡衣': 'pajamas', '内衣': 'underwear', '袜': 'socks', '过膝袜': 'thighhighs',
  '萝莉': 'loli', '御姐': 'mature_female', '正太': 'shota'
};

function normalizeTag(tag) {
  const key = String(tag || '').trim();
  if (!key) return '';
  const lower = key.toLowerCase();
  if (TAG_ALIAS[key]) return TAG_ALIAS[key];
  if (TAG_ALIAS[lower]) return TAG_ALIAS[lower];
  // 中文但没收录 → 没法查，直接丢掉（免得整串变 0 条），后面会回退随机
  if (/[\u4e00-\u9fa5]/.test(key)) return '';
  return key.replace(/\s+/g, '_');
}

// 画幅判定
//   默认（粗分档）：≥1.35 横、0.75~1.35 方、<0.75 竖
//   打开「自定义容忍」后：按理想比例 ±N%（横 1.78 / 方 1.33 / 竖 0.71），N 默认 10
const BAND_LOOSE = { '横图': [1.35, 99], '方图': [0.75, 1.35], '竖图': [0, 0.75] };
const IDEAL_AR = { '横图': 1.78, '方图': 1.33, '竖图': 0.71 };   // 方图按 booru 实际比例 4:3 算（不是 1:1）
// 时段兜底用的阶梯（天）：评分实在降不下来时，先小幅放宽时段，而不是直接跳到「不限」
const PERIOD_LADDER = [1, 3, 7, 14, 30, 90, 180, 365, 730, 1095, 2190];

const RATIO_BY_FAMILY = {
  systemSmall: 'RATIO_SMALL',
  systemMedium: 'RATIO_MEDIUM',
  systemLarge: 'RATIO_LARGE',
  systemExtraLarge: 'RATIO_XLARGE'
};

const DEFAULT_RATIO = {
  systemSmall: '方图',
  systemMedium: '横图',
  systemLarge: '方图',
  systemExtraLarge: '横图'
};

// Konachan 的 rating 只有三个值：s = safe / q = questionable / e = explicit；
// 用 SHOW_S / SHOW_Q / SHOW_E 三个开关选，ratingTagFor() 再把它们拼成服务端标签。
// （原来这里的「单选」映射表 RATING_TAG / RATING_ALLOWED 已无调用方，删掉）

// 排除用的敏感标签。-tag 反选只对 rating: 这类元标签生效，
// 所以只能抓回来后在本地按标签精确匹配剔除
const EXCLUDE_PRESETS = [
  { key: 'EX_NIPPLE', tags: ['nipples'] },                    // 露点（Konachan 只有复数写法）
  // 「白色」只按整词匹配：konachan 上 white_hair 有上万条，按段匹配会把白毛角色全灭
  { key: 'EX_WHITE', tags: ['white', 'transparent_background', 'transparent'], exact: true, on: true }   // 白底/透明底在桌面组件上都很难看，默认开
  // 其余排除项（胖次/内衣/透视/裸体/骆驼趾/萝莉/捆绑）已删除：
  // 两站标签命中率低、又容易把 q 级素材筛空；需要时用「过滤 · 自定义标签」临时补
];

const HARD_LIMIT_KB = 1200;   // 单张超过这个体积就跳过（iOS 桌面画不出来）
// 图床偶尔会返回风控网页而不是图片，用浏览器 UA 过掉大部分
const IMG_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

export default async function (ctx) {
  const family = ctx.widgetFamily || 'systemSmall';
  const cfg = readConfig(ctx.env, family);
  const now = Date.now();

  if (family === 'accessoryInline') {
    return { type: 'widget', children: [{ type: 'text', text: 'Konachan', maxLines: 1 }] };
  }
  if (family === 'accessoryCircular' || family === 'accessoryRectangular') {
    return buildAccessory(ctx, family, cfg);
  }

  const cooldownMs = cfg.cooldownMin > 0 ? cfg.cooldownMin * 60000 : 0;
  const storedCache = readJSON(ctx, K.cache + family);
  const cached = cacheRatingAllowed(storedCache, cfg) ? storedCache : null;
  const lastShow = Number(ctx.storage.get(K.lastShow + family) || 0) || 0;
  const remaining = cooldownMs - (now - lastShow);
  const sig = signature(cfg);
  cfg.ctr = { trunc: false };      // 本轮搜索是否被 deadline/预算截断过
  cfg.req = { n: 0 };              // 本轮已经发出的元数据请求数（硬上限，防放宽链连环打）
  const stale = !cached || cached.sig !== sig;

  // 锁定仅保留当前允许分级的缓存；撤销某分级时立即停止展示对应旧图。
  if (cfg.pin && cached && cached.dataUri) {
    const uiSig = uiSignature(cfg);
    if (cached.uiSig !== uiSig) {
      cached.uiSig = uiSig;
      writeJSON(ctx, K.cache + family, cached);
    }
    // 锁定期间最快 15 分钟醒一次：解锁后下一次刷新就能换图，不用等冷却/6 小时
    return buildWidget(cached, family, Object.assign({}, cfg, { cachedView: true }), new Date(now + Math.max(remaining, 15 * 60 * 1000)).toISOString());
  }

  if (cached && cached.dataUri && remaining > 0 && !stale) {
    // 这次渲染本来只返回缓存（5ms），顺手把袋子补好，让真正换图那次快一点。
    // 但别每次缓存命中都做：真联网补一次要 0.5~2 秒，会把「秒回」拖成「等一下」。
    // 现在 10 分钟内最多补一次，且补货本身被限制成 1 档 1 页、4 秒超时。
    if (cfg.cooldownMin > 0) {
      const pfKey = K.lastPrefetch + cfg.ratioLabel;
      const lastPf = Number(ctx.storage.get(pfKey) || 0) || 0;
      if (now - lastPf > 10 * 60000) await prefetchBag(ctx, cfg, sig);
    }
    const uiSig = uiSignature(cfg);
    if (cached.uiSig !== uiSig) {
      cached.uiSig = uiSig;
      writeJSON(ctx, K.cache + family, cached);
      return buildWidget(cached, family, Object.assign({}, cfg, { cachedView: true }), new Date(now + 60 * 1000).toISOString());
    }
    return buildWidget(cached, family, Object.assign({}, cfg, { cachedView: true }), new Date(now + remaining).toISOString());
  }

  // ── 候选池：按画幅分槽 ────────────────────────────────────────
  const poolKey = K.pool + cfg.ratioLabel;
  let pool = readJSON(ctx, poolKey) || {};
  if (pool.sig !== sig) pool = { page: 1, sig, plan: null };
  if (!pool.page) pool.page = 1;

  let history = readJSON(ctx, K.history);
  if (!Array.isArray(history)) history = [];
  const shown = readJSON(ctx, K.shown) || {};
  // 看过集合：lab_yd_seen_v1（短哈希）与 history/shown 取并集播种；只回答「看过没有」
  const seen = loadSeen(ctx, history, shown);

  const badSet = new Set(Object.keys(readBad(ctx)));

  // ── 洗牌袋 ──────────────────────────────────────────────
  // 一次只向源站要「一页清单」（100 条元数据，不下载图片），本地洗牌后逐张发；
  // 一袋之内绝不重复，袋与袋之间用「允许回放比例」控制重叠。
  let bag = readJSON(ctx, bagKey(cfg)) || {};
  if (bag.sig !== sig || !Array.isArray(bag.items)) bag = { sig, items: [] };
  // 旧版把局部空样本误记为全库尽；升级时只迁移搜索状态，不清袋子/历史。
  if (bag.searchRev !== 3) {
    bag.exhaustedAt = 0;
    resetSearchBackoff(bag); // v8.4.2 的共享退避来源不明，升级只清退避，不清候选。
    bag.searchRev = 3;
    writeJSON(ctx, bagKey(cfg), bag);
  }
  const retryState = readRetries(ctx);
  prepareBag(bag, seen, badSet, retryState);
  Object.keys(retryState).forEach(id => { if (retryState[id].nextAt > now) badSet.add(id); });
  writeJSON(ctx, bagKey(cfg), bag);

  let candidate = null;
  let recycled = false;
  let searches = 0;
  let refillEmpty = false;      // 人气档补袋零候选/失败：不能因为旧袋还有货就当成搜索成功
  let lastError = '';
  let errorStatus = null;

  // ① 按比例「回放」最久没出现的一张（默认 20%，均匀撒开，不会连着撞同一张）
  if (cfg.repeatPct > 0 && history.length && Math.random() * 100 < cfg.repeatPct) {
    const it = recycleFromHistory(history, shown, badSet, cached, cfg);
    if (it) { candidate = it; recycled = true; }
  }

  // 短负缓存只代表暂时没找到，不代表全库穷尽；现有候选始终优先：
  // 退避只阻止「新的元数据搜索」，不阻止发袋里已经有的候选。
  // 只有袋里也没货时才回放历史 —— 否则一进退避，每次刷新都被回放占住，
  // 即使袋里还有没看过的新候选也会连出「库尽轮换」（与上面这句注释自相矛盾）。
  const exhaustCd = Number(bag.nextSearchAt || 0) > now;
  if (!candidate && exhaustCd && !bag.items.length) {
    const it = recycleFromHistory(history, shown, badSet, cached, cfg);
    if (it) { candidate = it; recycled = true; }
  }

  // ③ 否则从袋里拿一张；袋空就补一袋
  while (!candidate && (bag.items.length || !exhaustCd) && searches < 4 && !pastDeadline(cfg)) {
    // 「人气」档：三路候选 + RRF 融合单独补袋（不走下面的季度切块翻页循环）。
    // 袋里还有货但放满 12 小时 → 先试着换一批新的；退避期内不换，保留旧袋继续发。
    const popularStale = cfg.sort === 'popular' && bag.items.length > 0
      && (!bag.popularAt || now - Number(bag.popularAt) > POPULAR_TTL_MS);
    if (cfg.sort === 'popular' && (!bag.items.length || (popularStale && !exhaustCd))) {
      if (exhaustCd && !bag.items.length) break;
      const oldItems = bag.items.slice();
      const r = await refillPopularBag(ctx, cfg, bag, pool, seen, badSet);
      searches += r.requests;
      if (r.error) { lastError = (r.error && r.error.message) || '搜索失败'; errorStatus = r.status || null; }
      if (!r.added) refillEmpty = r.requests > 0 || !!r.error;
      // 只补到几张新候选时，别把旧袋整袋换掉（旧袋可能还有 10 张）：
      // 新候选按 RRF 抽样顺序在前，旧候选去重后接后面补足到每袋张数
      if (r.added > 0 && oldItems.length) {
        bag.items = mergePopularItems(bag.items, oldItems, cfg.bagSize, seen, badSet);
      }
      bag.lastRefill = { a: r.added, r: r.requests, s: r.status || 0, k: r.seenBlocked || 0, f: r.filtered || 0 };
      pool.sig = sig;
      writeJSON(ctx, poolKey, pool);
      writeJSON(ctx, bagKey(cfg), bag);
      if (!bag.items.length) break;
    }
    if (!bag.items.length) {
      if (exhaustCd) break;
      // 一页里常有「批量上传大户」占掉大半（实测 Konachan 一页 100 条里 38 条同一个人），
      // 按画师设了上限之后一页只剩几张 → 多取几页合并，最多 6 页
      let acc = [];
      let pages = 0;
      let shiftedBlock = null;     // 本轮已经 shift 出去的时间块（出错要还回去）
      let searchFailed = false;
      // 取「单次 search 的最大值」而不是多页累加：块里只有 3 张图时，
      // 6 页各回 3 条累加成 18 ≥ 12，会把薄块判成厚块
      let rawGot = 0;
      const maxPages = bag.exhaustedAt ? 1 : 6;   // 库尽后的重搜只取 1 页（原来读的是局部 cfg.lightRetry，恒为 6）
      // 凑袋看「去重后的有效数」：一页里同一画师的变体会被 dedupeVariants 砍掉，
      // 只看去重前 acc.length 常常 50 张凑满、去重后只剩十几张甚至 0 张却不再翻页
      const dedupedLen = () => dedupeVariants(acc, cfg.variantDedupe, cfg.artistCap).length;
      while (pages < maxPages && dedupedLen() < cfg.bagSize && searches < 6) {
        try {
          let c = cfg;
          if (cfg.monthSlice && cfg.periodDays > 0 && !bag.noMonth) {
            if (!Array.isArray(bag.blocks) || !bag.blocks.length) bag.blocks = shuffleArr(blockKeys(cfg.periodDays));
            let blk = null, rg = null;
            while (bag.blocks.length && !rg) {        // 「权重」档：被成熟期吃掉的块直接跳过
              blk = bag.blocks.shift();
              rg = clipRange(cfg, blk);
            }
            if (rg) {
              c = Object.assign({}, cfg, { dateFilter: 'date:' + rg.from + '..' + rg.to, monthLock: true });
              shiftedBlock = blk;
            }
          }
          // 有库尽记录但冷却已过 → 这次只做一次轻量重搜（1 档 1 页），确认是不是真没新图了
          if (bag.exhaustedAt) c = Object.assign({}, c, { lightRetry: true });
          // order:random 每次请求都会重新随机（实测连打三次 page=1 的并集 284/300），
          // 所以随机/权重档根本不需要翻页：固定 page=1 就是全块均匀抽样。
          // 以前随机抽页 1..14，块里只有 100 张时 13/14 的请求落在空页上 →
          // 4 次搜索全空就被误判成「库尽」，剩下的图再也取不到。
          const state = searchState(pool, c);
          const page = isRandomLike(cfg) ? 1 : Math.max(1, state.page || 1);
          c = Object.assign({}, c, { queryPages: pool.queryPages });
          const res = await search(ctx, c, page, state.plan, badSet, seen);
          if (truncated(cfg) && shiftedBlock) bag.blocks.unshift(shiftedBlock);
          shiftedBlock = null;              // 这一块已经真的查过，不用还
          // 注意：不要因为「全局预算见底」就提前结束翻页 —— 实测热度档唯一图会从
          // 690 掉到 330（顺序翻页本来就要好几页）。超额请求由 call() 里的 req.n 上限挡掉，
          // 代价只是多几次空转，不会多打请求。
          pages++;
          searches++;
          if (!isRandomLike(cfg) && !truncated(cfg)) state.page = page >= pageCapFor(c) ? 1 : page + 1;
          if (res.ok) state.plan = res.plan || null;
          pool.sig = sig;
          writeJSON(ctx, poolKey, pool);

          const got = (res.fresh && res.fresh.length) ? res.fresh : (res.items || []);
          rawGot = Math.max(rawGot, res.raw || 0);   // 本次补袋里单次 search 回的最大条数（过滤前）
          const unseen = got.filter(it => !seen.has(String(it.uid)) && !badSet.has(String(it.uid)));
          // 只收真正没看过的。以前这里会把「全看过」的 stale 图塞进袋子兜底，
          // 取出时又被 seen 丢掉 → 白占袋子，外层还会再补一轮白烧请求预算；回放交给 recycleFromHistory。
          const add = unseen;
          // 空响应和随机旧样本都不是全库尽证据；仍要走后续块。
          if (!add.length) continue;
          // 跨页也去重（同一张图两页都可能出现）
          const have = new Set(acc.map(it => String(it.uid)));
          add.forEach(it => { if (!have.has(String(it.uid))) { have.add(String(it.uid)); acc.push(it); } });
        } catch (e) {
          lastError = (e && e.message) || '搜索失败';
          errorStatus = e && e.status ? e.status : null;
          searchFailed = true;
          // 断网/超时跟「这一块本来就没图」是两回事：块还回去，也不计入空块计数
          if (shiftedBlock) bag.blocks.unshift(shiftedBlock);
          break;
        }
      }
      // 库尽状态下补袋毫无意义（袋里只会装回看过的图），
      // 不在这里刹住的话，外层循环还能再跑 3 轮 → 一次刷新 4 次轻量搜索
      if (!acc.length && bag.exhaustedAt) {
        writeJSON(ctx, bagKey(cfg), bag);
        break;
      }
      // 联网失败：这跟「素材太薄」不是一回事，直接收工去走回放，
      // 绝不能顺手把 noMonth 打开（否则断网几次之后切块就永久关了）
      if (searchFailed && !acc.length) {
        writeJSON(ctx, bagKey(cfg), bag);
        break;
      }
      // 失败但手上已经取到几张 → 继续装袋，别浪费已经花掉的请求
      // 这一块没货（比如块内的图全看过了）→ 先换一块试试，别马上关掉切块
      // （以前直接置 noMonth=true，会永久放弃按月切块，时间分布就散了）
      if (!acc.length && !searchFailed && !truncated(cfg) && cfg.monthSlice && cfg.periodDays > 0 && !bag.noMonth) {
        bag.emptyBlocks = (bag.emptyBlocks || 0) + 1;
        if (bag.emptyBlocks >= 3) {
          bag.noMonth = true;            // 连换三块全空 → 改用整个时段兜底
          bag.emptyBlocks = 0;
        }
        bag.items = [];
        writeJSON(ctx, bagKey(cfg), bag);
        continue;
      }
      bag.emptyBlocks = 0;
      const uniq = dedupeVariants(acc, cfg.variantDedupe, cfg.artistCap);
      bag.items = (cfg.weighted ? weightedShuffle(uniq, cfg.weightK) : shuffleArr(uniq)).slice(0, cfg.bagSize);
      // 只有在「源站这一块本来就没什么图」时才放弃切块。
      // rawGot = 补袋期间单次 search 回的最大条数（不是过滤后的未看过数，也不是多页累加）；再加迟滞：
      // 连续 2 次薄才关、连续 2 次厚才开，避免块与块之间来回抖
      // 只有「一条都没取回来且是被截断的」才不算薄（避免把没预算误判成没素材）
      const thin = !(truncated(cfg) && rawGot === 0) && rawGot < Math.min(12, cfg.bagSize);
      bag.thin = thin ? (bag.thin || 0) + 1 : 0;
      bag.thick = thin ? 0 : (bag.thick || 0) + 1;
      if (bag.thin >= 2) bag.noMonth = true;
      else if (bag.thick >= 2) bag.noMonth = false;
      writeJSON(ctx, bagKey(cfg), bag);
      if (!bag.items.length) break;
    }
    if (bag.items.length) {
      // 正常取图同样要跳过「看过的 / 判坏的」：以前这里只裸 shift，
      // 于是补袋时兜底塞进来的旧图会被正常路径再发一次（只有下载失败换图那条路在查）
      while (bag.items.length && !candidate) {
        const next = bag.items.shift();
        if (!next) continue;
        const nextId = String(next.uid);
        if (badSet.has(nextId)) continue;
        if (seen.has(nextId)) continue;      // 看过的直接扔，不再留作兜底
        candidate = next;
      }
      writeJSON(ctx, bagKey(cfg), bag);
      // 库尽状态下的轻量重搜只允许跑一轮：袋里补回来的都是看过的图，
      // 被丢弃后袋子又空 → 外层 while 会再补一轮，一次刷新能连发 4 个请求
      if (bag.exhaustedAt && !candidate) break;
      // 人气档刚补的一袋若在取出时全被判过/判坏（极端情况），也不要再补一次
      if (cfg.sort === 'popular' && !candidate) break;
    }
  }

  // 调试用：非人气档的最近一次补袋结果（人气档在补袋分支里写）
  if (searches > 0 && cfg.sort !== 'popular') bag.lastRefill = { a: bag.items.length, r: searches, s: errorStatus || 0 };

  if (searches > 0 || lastError) {
    // 人气补袋零候选/失败时即便旧袋还有货，也不算搜索成功 → 照样进短退避
    if (candidate && !recycled && !refillEmpty) resetSearchBackoff(bag);
    else deferSearch(bag, errorStatus);
    writeJSON(ctx, bagKey(cfg), bag);
  }

  // 搜完仍空 → 仅本轮按「最久没出现过」回放，不据此断言全库尽
  if (!candidate) {
    const it = recycleFromHistory(history, shown, badSet, cached, cfg);
    if (it) {
      candidate = it;
      recycled = true;
    }
    // 有限页数、随机抽样、降档查询都无法证明全库已遍历。
    // 保留本轮回放兜底，但不把「没找到」升级成六小时全局冷却。
  } else if (!recycled && !refillEmpty) {
    resetSearchBackoff(bag);
    if (bag.exhaustedAt) {                          // 又拿到真正的新图 → 解除库尽状态
      bag.exhaustedAt = 0;
      writeJSON(ctx, bagKey(cfg), bag);             // 不落盘的话下次仍按「库尽」只走 1 页轻量重搜
    }
  }

  if (!candidate) {
    if (cached && cached.dataUri) {
      return buildWidget(Object.assign({}, cached, { searches }), family,
        Object.assign({}, cfg, { cachedView: true, liveDbg: dbgSnapshot(bag, cfg) }), new Date(now + 10 * 60000).toISOString());
    }
    return buildError(lastError || emptyHint(cfg), cfg, new Date(now + 15 * 60000).toISOString());
  }

  // ── 下载（sample 图：1500px 长边、200~500KB）─────────────────
  let img = null;
  let tries = 0;
  let retriedSame = false;
  const deferred = []; // 临时失败仅推迟到下一轮，不持久拉黑。
  while (!img && candidate && tries < 3 && !pastDeadline(cfg)) {
    tries++;
    try {
      const referer = 'https://' + (SITE_DOMAIN[candidate.site] || 'konachan.com') + '/';
      img = await download(ctx, candidate.sample || candidate.file, cfg, referer);
    } catch (e) {
      lastError = (e && e.message) || '图片下载失败';
      if (e && (e.status === 429 || e.status === 403)) {
        errorStatus = e.status;
        noteRetry(ctx, candidate.uid, e);
        break;
      }
      if (e && e.budget) break;
      const permanent = e && [404, 410, 413].includes(e.status);
      if (!permanent && !retriedSame && tries < 3) {
        retriedSame = true;
        continue;
      }
      if (permanent) {
        badSet.add(String(candidate.uid));
        markBad(ctx, candidate.uid);
      } else {
        noteRetry(ctx, candidate.uid, e);
        if (!recycled && !seen.has(String(candidate.uid))) deferred.push(candidate);
      }
      const networkWide = !permanent && e && (e.kind === 'transport' || e.status >= 500);
      candidate = null;
      retriedSame = false;
      if (networkWide) break; // 图床传输/服务异常只停下载，不改变元数据搜索退避。
      // 最后一次失败后不再提前取出下一张，避免无下载机会却消耗候选。
      while (tries < 3 && bag.items.length && !candidate) {
        const next = bag.items.shift();
        if (next && !badSet.has(String(next.uid)) && !seen.has(String(next.uid))) { candidate = next; recycled = false; }
      }
      writeJSON(ctx, bagKey(cfg), bag);
    }
  }
  // 包括未进入循环、403/429、预算退出：归还尚未成功展示的候选。
  if (!img && candidate && !recycled && !seen.has(String(candidate.uid)) && !badSet.has(String(candidate.uid))) deferred.unshift(candidate);
  const queuedIds = new Set(bag.items.map(it => String(it.uid)));
  deferred.forEach(it => {
    if (!queuedIds.has(String(it.uid))) { bag.items.push(it); queuedIds.add(String(it.uid)); }
  });
  prepareBag(bag, seen, new Set(Object.keys(readBad(ctx))), readRetries(ctx));
  writeJSON(ctx, bagKey(cfg), bag);

  if (!img) {
    const wait = errorStatus === 429 ? 45 : (errorStatus === 403 ? 20 : 10);
    if (cached && cached.dataUri) return buildWidget(Object.assign({}, cached, { searches }), family,
      Object.assign({}, cfg, { cachedView: true, liveDbg: dbgSnapshot(bag, cfg) }), new Date(now + wait * 60000).toISOString());
    return buildError(lastError || '图片下载失败', cfg, new Date(now + Math.min(wait, 15) * 60000).toISOString());
  }

  clearRetry(ctx, candidate.uid);
  const meta = candidate.meta || { pd: 0, rl: 0, tf: 0 };
  const entry = {
    id: candidate.id,
    uid: candidate.uid,
    ar: candidate.sampleW && candidate.sampleH ? +(candidate.sampleW / candidate.sampleH).toFixed(2) : null,
    dim: candidate.sampleW && candidate.sampleH ? `${candidate.sampleW}×${candidate.sampleH}` : '',
    rating: candidate.rating,
    score: candidate.score,
    site: candidate.site,
    page: candidate.page,
    dataUri: img.dataUri,
    sizeKb: Math.round(img.bytes / 1024),
    tags: (candidate.tags || '').split(' ').slice(0, 6).join(' '),
    queryTags: cfg.tagsJoined,
    // 角标按「这张图实际是按什么档位抓来的」算，存进池子也带着，换刷新不会丢
    tagFallback: !!meta.tf,
    periodRelaxed: (meta.pd || 0) !== strictMeta(cfg).pd,
    ratioRelaxed: !!meta.rl,
    recycled,                     // true = 库尽，这张是看过的图轮换出来的
    searches,
    uiSig: uiSignature(cfg),
    sig,
    at: now,
    // DEBUG 诊断：袋余量 / 连续搜索落空次数 / 退避剩余分钟 / 最近一次补袋（added/requests/status）
    // 看到「库尽轮换」时先看这里：袋>0 还回放才算异常；退>0 说明只是在退避期
    dbg: dbgSnapshot(bag, cfg)
  };

  const cacheOk = writeJSON(ctx, K.cache + family, entry);
  if (!cacheOk) entry.cacheFailed = true;
  let writeFailed = false;
  const hi = history.findIndex(x => String(x) === String(candidate.uid));
  if (hi >= 0) history.splice(hi, 1);
  history.push(candidate.uid);
  while (history.length > cfg.maxHistory) history.shift();
  if (!writeJSON(ctx, K.history, history)) writeFailed = true;
  // 记住最近展示过的图（只留元数据，不含 base64），供「回放」用
  // 回放只需要「能重新下载的一张图」：sample 地址 + 尺寸 + 分级 + 画幅标签。
  // 键就是 uid，所以不用再存一遍。实测单条约 345 字节（sample 文件名里带整串标签），
  // 2000 条约 674KB。
  shown[String(candidate.uid)] = {
    s: candidate.sample, w: candidate.sampleW, h: candidate.sampleH, m: shortSideOf(candidate),
    i: candidate.id, r: candidate.rating, l: cfg.ratioLabel, f: filterSig(cfg),
    z: Math.ceil((candidate.sampleSize || 0) / 1024), t: candidate.created || 0,
    // 角标要用的两个事实：当初的时段天数、标签有没有被丢掉（0 会显示成「⚠时段」）
    p: (meta.pd || 0), g: meta.tf ? 1 : 0,
    // 回放出来的条目要保住「当初是放宽档」的标记，否则每轮换一次就退化成严格档、然后卡死
    x: (meta.rl || candidate.x) ? 1 : 0,
    d: candidate.site === 'konachanR18' ? 1 : 0
  };
  // 与 history 保持同一窗口：否则最老的几百条在 history 里却没有元数据，
  // 轮换时会全部被跳过，实际可轮换的范围比「记忆窗口」小一截。
  const keepShown = {};
  history.forEach(id => { const k = String(id); if (shown[k]) keepShown[k] = shown[k]; });
  if (!writeJSON(ctx, K.shown, keepShown)) writeFailed = true;
  // 看过集合最后写：history/shown 先落盘，中途崩溃也能靠并集播种补回来；
  // 回放旧图也要把它移到 seen 末尾（否则反复回放的图会在头部被裁掉、之后又被当新图抓回来）
  seen.mark(candidate.uid);
  if (!seen.save()) writeFailed = true;
  // 写失败（storage 满/超限）会把去重/回放池悄悄丢一部分，DEBUG 里标出来
  if (writeFailed) entry.writeFailed = true;
  ctx.storage.set(K.lastShow + family, String(now));

  return buildWidget(entry, family, cfg, nextIso(cfg.cooldownMin > 0 ? cfg.cooldownMin : 15));
}

/* ============================ 配置 ============================ */

// 洗牌参数不再暴露成变量：按「排序」自动套用一套预设
//   随机 = 大袋子、按季度切块、不回放
//   权重 = 大袋子、按季度切块、按分数加权洗牌、不回放 + 14 天成熟期
//   人气 = 小袋子、不分块：近 14 天 + 15~180 天 + 官方周榜三路候选，RRF 名次融合后加权抽样
const SORT_PRESETS = {
  random:  { bagSize: 50, monthSlice: true,  variantDedupe: true, artistCap: 8, repeatPct: 0 },
  weight:  { bagSize: 40, monthSlice: true,  variantDedupe: true, artistCap: 8, repeatPct: 0 },
  popular: { bagSize: 15, monthSlice: false, variantDedupe: true, artistCap: 3, repeatPct: 5 }
};

// 记忆窗口与看过集合。实测 shown 单条约 345 字节（sample 文件名带整串标签）、
// history 单条 uid 约 36 字节、seen 每条 16 字符 → 2000 shown ≈ 674KB、2000 history ≈ 70KB、
// 10000 seen ≈ 156KB。seen 用 16 位短哈希换记忆长度：1 万条约等于 200 天（一天 48 张）。
const MAX_HISTORY = 2000;
const MAX_SEEN = 10000;

// 人气档：袋子保质期（榜单一隔夜就旧了）；官方周榜缓存；严格档请求上限；目标候选数（= 3 × 每袋 15）
const POPULAR_TTL_MS = 12 * 3600 * 1000;
const POPULAR_OFFICIAL_TTL_MS = 6 * 3600 * 1000;
const POPULAR_STRICT_REQ = 6;
const POPULAR_TARGET = 45;
const POPULAR_MATURE_PAGE_CAP = 40;
const RRF_K = 60;
// RRF 各路权重：近 14 天最高（保证新近热门优先），成熟路次之（质量下限和供给），官方榜只作加成
const RRF_W = { recent: 1.0, mature: 0.8, official: 0.7, ext: 0.6, tf: 0.8, rl: 0.8 };

// 库尽后的重搜冷却：期间只按历史轮换，不再向源站要数据
const EXHAUST_RECHECK_MS = 6 * 3600 * 1000;
// 单次渲染的联网总预算。yaml 里 timeout 是 60 秒，但小组件等 20 秒就已经很难看了，
// 所以这里自己设一条更紧的线：到点就用手上的结果（袋里/缓存/回放）收工。
const DEADLINE_MS = 18000;
const META_TIMEOUT_MS = 8000;    // 单次元数据请求
const IMG_TIMEOUT_MS = 12000;    // 单张图下载
const SEARCH_BUDGET = 9;         // 单次 search() 的请求上限：放宽链最多 9 档（含 tf+rl 组合档），设小会跑不到最后两档
const MAX_REQ_PER_RENDER = 12;   // 单次渲染的元数据请求总上限（一条完整的放宽链 8 档 + 再补 4 次翻页）

// 「权重」档的两个固定值（不暴露成设置项）
const MATURE_DAYS = 14;   // 成熟期：最近 14 天的投稿不参与，等分数涨完了再判
const WEIGHT_K = 0.4;     // 分数权重指数：w = (score+1)^0.4，温和偏向高分，不饿死低分池

function readConfig(env, family) {
  const s = (k, d) => {
    const v = env && env[k];
    return v === undefined || v === null || String(v).trim() === '' ? d : String(v).trim();
  };
  const bool = (k, d) => {
    const v = s(k, '');
    if (!v) return d;
    return /^(1|true|yes|on|开)$/i.test(v);
  };
  const int = (k, d, min, max) => {
    const n = parseInt(s(k, ''), 10);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };

  // 分级：三个独立开关，自由组合（至少留一个）
  const rawAllowed = (() => {
    const hasToggle = ['SHOW_S', 'SHOW_Q', 'SHOW_E'].some(k => s(k, '') !== '');
    if (hasToggle) {
      const out = [];
      if (bool('SHOW_S', true)) out.push('s');
      if (bool('SHOW_Q', true)) out.push('q');
      if (bool('SHOW_E', false)) out.push('e');
      return out;
    }
    // 兼容旧的单选 RATING
    const legacy = s('RATING', '全年龄 + 擦边');
    if (legacy === '仅全年龄') return ['s'];
    if (legacy === '仅擦边') return ['q'];
    if (legacy === '仅工口') return ['e'];
    if (legacy === '全部（含工口）' || legacy === '全部（含 R18）' || legacy === '全部') return ['s', 'q', 'e'];
    return ['s', 'q'];
  })();
  const allowed = rawAllowed.length ? rawAllowed : ['s'];   // 全关掉就按全年龄，别把自己筛空

  // 画幅：默认一个变量管所有尺寸（「自动」= 小方 / 中横 / 大方 / 超大横）；
  // 但允许按尺寸单独覆盖 —— RATIO_SMALL / MEDIUM / LARGE / XLARGE 优先于 RATIO_MODE
  const familyKey = RATIO_BY_FAMILY[family];
  const perFamilyRatio = familyKey ? s(familyKey, '') : '';
  const ratioSel = (perFamilyRatio && perFamilyRatio !== '跟随')
    ? perFamilyRatio
    : s('RATIO_MODE', '自动');
  const ratioLabel = ratioSel === '自动' ? (DEFAULT_RATIO[family] || '横图') : ratioSel;
  const ratioMode = ratioLabel === '不限' ? 'any' : 'band';
  const customOn = bool('RATIO_CUSTOM', true);      // 开箱即用：默认按理想比例 ±10% 收
  const tolPct = Math.min(50, Math.max(5, int('RATIO_TOL', 10, 5, 50)));   // 留空默认 10%，限制 5~50
  const band = (() => {
    if (!BAND_LOOSE[ratioLabel]) return null;                              // 「不限」不筛
    if (!customOn) return BAND_LOOSE[ratioLabel];
    const ideal = IDEAL_AR[ratioLabel];
    return [ideal * (1 - tolPct / 100), ideal * (1 + tolPct / 100)];
  })();

  const sortLabel = s('SORT', '权重');
  // 老用户 env 里存的旧值也要接住：「热度」并入「人气」（同样是“看榜单”的诉求），
  // 「最新」继续落「权重」（跳过刚发的、等分数涨完）。
  // 顺序不能反：/人气|popular|热度|score/ 先匹配，其余才看权重。
  const sort = /人气|popular|热度|score/i.test(sortLabel) ? 'popular'
    : (/权重|weight|最新|date/i.test(sortLabel) ? 'weight' : 'random');
  const preset = SORT_PRESETS[sort] || SORT_PRESETS.random;

  // 时段：Konachan 支持 date:>YYYY-MM-DD、date:A..B、date:<YYYY-MM-DD
  const periodLabel = s('PERIOD', '三年内');
  const periodDays = {
    '一天内': 1, '一周内': 7, '一个月内': 30, '三个月内': 90,
    '半年内': 180, '一年内': 365, '两年内': 730, '三年内': 1095, '六年内': 2190
  }[periodLabel] || 0;
  // 人气档：有效时段上限 180 天（PERIOD 选更长也只取近半年；选更短就按所选）
  const popularPeriodDays = sort === 'popular' ? Math.min(periodDays || 180, 180) : 0;
  // 成熟期（只在「权重」档启用）：最近 14 天的投稿分数还没涨完，先不参与评选
  const matureAt = sort === 'weight' ? Date.now() - MATURE_DAYS * 86400000 : 0;
  // 人气档的三路查询各自拼日期（recent / mature / 官方榜），这里不再生成单一 dateFilter
  const dateFilter = sort === 'popular' ? '' : dateFilterFor(periodDays, matureAt);

  // 排除标签：开关命中的 + 手填的
  const exclude = (() => {
    const seg = [];   // 按 `_` 分段匹配（nipples 命中 erect_nipples）
    const exact = []; // 整词匹配（white 不误伤 white_hair）
    EXCLUDE_PRESETS.forEach(p => {
      if (!bool(p.key, !!p.on)) return;
      (p.exact ? exact : seg).push(...p.tags);
    });
    s('EXCLUDE_EXTRA', '')
      .split(/[,，、|]/)                              // 只用逗号分组：空格是标签内部的（erect nipples → erect_nipples）
      .map(x => x.trim().toLowerCase().replace(/\s+/g, '_'))
      .filter(Boolean)
      .forEach(t => seg.push(t));
    return { seg: Array.from(new Set(seg)), exact: Array.from(new Set(exact)) };
  })();

  const tagsInput = s('TAGS', '');
  // 只要用了逗号（或中文逗号/顿号/竖线），整串就是 OR；完全没逗号时，空格才是 AND。
  // 这样 "a, b" 里逗号后的空格只是排版，不会把逻辑改回全部命中。
  const tagsOr = /[,，、|]/.test(tagsInput);
  const rawTags = tagsInput
    .split(/[\s,，、|]+/)
    .map(x => x.trim())
    .filter(Boolean)
    .map(normalizeTag)
    .filter(Boolean);

  return {
    tags: rawTags,
    tagsOr,
    // 保留分隔符：filterSig 才能分清 "a b" 和 "a,b"，换逻辑时袋子/历史回放不会串
    tagsJoined: rawTags.join(tagsOr ? ',' : ' '),
    sort,
    sortLabel: sort === 'popular' ? '人气' : (sort === 'weight' ? '权重' : '随机'),
    periodLabel,
    periodDays,
    popularPeriodDays,
    dateFilter,
    excludeSeg: exclude.seg,
    excludeExact: exclude.exact,
    ratioLabel,
    ratioMode,
    bandLo: band ? band[0] : 0,
    bandHi: band ? band[1] : 99,
    customOn,
    tolPct,
    ratingTag: ratingTagFor(allowed),
    // 服务端标签只是第一道闸；本地再校验一次，
    // 防止「标签无结果→退回随机」时把没勾的等级漏进来
    ratingAllowed: allowed,
    minW: int('MIN_W', 1024, 200, 4000),
    cooldownMin: int('COOLDOWN', 30, 0, 24 * 60),
    maxHistory: MAX_HISTORY,  // 记忆/回放窗口（去重靠 seen 集合，这里只管回放池深度）
    showInfo: bool('SHOW_INFO', false),   // 默认不显示，想看再手动打开
    pin: bool('PIN', false),              // 锁定当前图：打开后不换图、不联网
    // 洗牌参数由「排序」决定（见 SORT_PRESETS），不再单独暴露成变量
    weighted: sort === 'weight',
    matureAt,
    weightK: WEIGHT_K,
    repeatPct: preset.repeatPct,
    bagSize: preset.bagSize,
    monthSlice: preset.monthSlice,
    artistCap: preset.artistCap,
    variantDedupe: preset.variantDedupe,
    debug: bool('DEBUG', false),
    metaTimeoutMs: META_TIMEOUT_MS,
    dlTimeoutMs: IMG_TIMEOUT_MS,
    startedAt: Date.now(),
    deadline: Date.now() + DEADLINE_MS
  };
}

// 由选中的等级集合反推服务端标签：全选=不传；选一个=rating:x；选两个=排除第三个
function ymdDaysAgo(days) {
  const d = new Date(Date.now() - days * 24 * 3600 * 1000);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

function ratingTagFor(allowed) {
  if (allowed.length >= 3) return '';
  if (allowed.length === 1) return 'rating:' + allowed[0];
  const missing = ['s', 'q', 'e'].filter(k => allowed.indexOf(k) < 0)[0];
  return missing ? '-rating:' + missing : '';
}

function uiSignature(cfg) {
  return [cfg.showInfo, cfg.debug].join('|');
}

// 32 位字符串哈希（FNV-1a），把「筛选条件」压成几个字符存进 shown
function hash32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i) & 0xff;
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return h.toString(36);
}

// 同上的 32 位定长十六进制版本（带种子），给非 md5 的 uid 做短哈希用
function hash32Hex(str, seed) {
  let h = (seed >>> 0) || 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i) & 0xff;
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return ('0000000' + (h >>> 0).toString(16)).slice(-8);
}

// 看过集合的键：固定 16 位十六进制。
//   uid = m<32位md5> → 取 md5 前 16 位（与 uid 一一对应、可复算，2 万条内碰撞概率可忽略）
//   其它 uid（i<host>_<id>）→ 两路不同种子的 FNV-1a 拼 16 位
function seenKey(uid) {
  const s = String(uid || '');
  if (/^m[0-9a-f]{32}$/i.test(s)) return s.slice(1, 17).toLowerCase();
  return hash32Hex(s, 0x811c9dc5) + hash32Hex(s, 0x9e3779b9);
}

// 看过集合：lab_yd_seen_v1 = { v:1, s:"<16位哈希定长拼接>" }，顺序即 FIFO（越靠前越早看过）。
// 只回答「看过没有」；回放哪张仍由 history/shown 决定，两者职责不混。
// 加载时与 history + shown 取并集播种：换键、写失败、被清、退回旧版期间看过的图都能补回来。
function loadSeen(ctx, history, shown) {
  const st = { ids: [], set: new Set(), hist: new Set(), dirty: false };
  const raw = readJSON(ctx, K.seen);
  const okKey = /^[0-9a-f]{16}$/;
  if (raw && raw.v === 1 && typeof raw.s === 'string' && raw.s.length % 16 === 0) {
    for (let i = 0; i < raw.s.length; i += 16) {
      const seg = raw.s.slice(i, i + 16);
      if (okKey.test(seg) && !st.set.has(seg)) { st.set.add(seg); st.ids.push(seg); }
      else st.dirty = true;               // 损坏/重复片段丢弃，不把整个集合判废
    }
  } else if (raw) st.dirty = true;         // 解析失败/版本不对 → 当空集合，从 history+shown 重建

  const seed = u => {
    const s = String(u);
    if (st.hist.has(s)) return;
    st.hist.add(s);
    const k = seenKey(s);
    if (!st.set.has(k)) { st.set.add(k); st.ids.push(k); st.dirty = true; }
  };
  (Array.isArray(history) ? history : []).forEach(seed);
  if (shown && typeof shown === 'object') Object.keys(shown).forEach(seed);

  if (st.ids.length > MAX_SEEN) {
    st.ids = st.ids.slice(st.ids.length - MAX_SEEN);
    st.set = new Set(st.ids);
    st.dirty = true;
  }
  st.has = uid => {
    const s = String(uid);
    return st.hist.has(s) || st.set.has(seenKey(s));
  };
  // 显示成功后调用：把这张移到末尾（FIFO），并裁剪到上限
  st.mark = uid => {
    const k = seenKey(uid);
    const i = st.ids.indexOf(k);
    if (i >= 0) st.ids.splice(i, 1);
    st.ids.push(k);
    st.set.add(k);
    while (st.ids.length > MAX_SEEN) {
      const old = st.ids.shift();
      if (old !== k) st.set.delete(old);
    }
    st.dirty = true;
  };
  st.save = () => {
    if (!st.dirty) return true;
    const okw = writeJSON(ctx, K.seen, { v: 1, s: st.ids.join('') });
    if (okw) st.dirty = false;             // 写失败保留 dirty，本轮内存集合照常可用
    return okw;
  };
  if (st.dirty) st.save();                 // 播种/修复/裁剪后立刻写回
  return st;
}

// 「筛选条件」指纹：标签、分级、排除项、最小短边。回放旧图前用它判断配不配。
function filterSig(cfg) {
  return hash32([
    cfg.tagsJoined, cfg.ratingAllowed.join(''),
    cfg.excludeSeg.join(','), cfg.excludeExact.join(','), cfg.minW,
    cfg.customOn ? 'C' + cfg.tolPct : 'L',          // 画幅容忍度
    cfg.periodLabel                                   // 时段（用名字，别用按天变的 dateFilter）
    // 也不带「成熟期」标记：权重档的「最近 14 天不参与」由 fitsCfg 单独查（cfg.matureAt），
    // 带进来会让「随机 ↔ 权重」切换时整批历史判成不可回放
    // 不把 cfg.sort 放进来：排序只影响取图策略（权重档的 14 天成熟期由 fitsCfg 单独查），
    // 放进来会让「换一次排序」把整批历史判成不可回放
  ].join('|'));
}

// 注意不能把 dateFilter 放进来：它是「date:>2025-12-08」这种按当天算出来的字符串，
// 每天 0 点都会变一次 —— 那会让袋子/切块/库尽状态每天重置，缓存也会被判成过期强制换图。
function signature(cfg) {
  return ['r841', filterSig(cfg), cfg.sort, cfg.periodLabel + (cfg.matureAt ? 'M' : ''),
    cfg.ratioLabel, cfg.customOn ? 'C' + cfg.tolPct : 'L',
    cfg.repeatPct, cfg.bagSize, cfg.monthSlice ? 1 : 0].join('|');
}

function nextIso(minutes) {
  return new Date(Date.now() + Math.max(1, minutes) * 60000).toISOString();
}

function emptyHint(cfg) {
  if (cfg.tags.length) return '「' + cfg.tagsJoined + '」在 Konachan 没有结果，试试换成更常见的标签（例如 landscape、hatsune_miku）';
  return '没有取到图片，稍后会自动重试';
}

/* ============================ 搜索 ============================ */

function konachanHostFor(cfg) {
  const wantsAdult = cfg.ratingAllowed.some(k => k === 'q' || k === 'e');
  return wantsAdult ? 'konachanR18' : 'konachan';
}

function hostsFor(cfg) {
  return [konachanHostFor(cfg)];    // 单源：只走 Konachan（.net 全年龄 / .com 含 q·e）
}

// 注意：标签之间必须用「空格」分隔再整体 encodeURIComponent。
// 如果先拼 '+' 再编码，'+' 会变成 %2B（字面加号），服务端就不当作分隔符了——
// 整个串被当成一个不存在的标签，返回一堆随机图，分级/标签筛选全部失效。
// 时间过滤统一在这里拼：下限=时段，上限=成熟期（只有「权重」档有上限）
function dateFilterFor(days, matureAt) {
  const hi = matureAt ? ymdDaysAgo(MATURE_DAYS) : '';
  if (!hi) return days ? 'date:>' + ymdDaysAgo(days) : '';
  // 时段比成熟期还短（选了「一天内」「一周内」）→ 那个窗口里全是没涨完分的图，
  // 这时忽略时段下限，只保留 14 天前的上限，否则必然空结果
  if (!days || days <= MATURE_DAYS) return 'date:<' + hi;
  return 'date:' + ymdDaysAgo(days) + '..' + hi;
}

// 「随机」和「权重」都是随机取样，取页/翻页策略一致，只是「权重」多一道加权洗牌
// Konachan 单个 3 个月块实测约 1272 张 rating:s（= 13 页 × 100）。
// 原来的 5 页只够 500 张，块里 60% 的图永远抽不到 —— 这是「看起来在去重、其实池子只有一半」的主因。
// 游标 schema 独立于 signature：升级只清搜索进度，不清袋子/历史/图片缓存。
const CURSOR_SCHEMA = 2;
const MAX_RANGE_CURSORS = 128;
const MAX_QUERY_CURSORS = 512;

function logicalRange(cfg) {
  const df = cfg.dateFilter || '';
  if (!df) return 'none';
  const m = df.match(/^date:(\d{4})-(\d{2})-\d{2}\.\.(\d{4})-(\d{2})-\d{2}$/);
  if (cfg.monthLock && m) {
    const q = Math.ceil(Number(m[2]) / 3);
    // 旧 bag 里可能还留着跨自然季度的滑动块，保留精确身份，待消费完自然淘汰。
    if (m[1] !== m[3] || q !== Math.ceil(Number(m[4]) / 3)) return 'legacy-block:' + df;
    return m[1] + '-Q' + q + (cfg.matureAt ? ':mature' : ':fresh');
  }
  // 非生成的日期表达式保留原义（也便于兼容外部调用）。
  if (df && !/^date:(?:[<>]\d{4}-\d{2}-\d{2}|\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2})$/.test(df)) return 'literal:' + df;
  return 'rolling:' + (cfg.periodDays || 0) + (cfg.matureAt ? ':mature' : ':fresh');
}

function queryCursorKey(host, cfg, useTags) {
  let tags = buildTagString(cfg, useTags);
  // 只规范化 buildTagString 最后追加的系统日期项，绝不改用户标签里的 date:、
  // source:、re:zero 等内容；HTTP 请求仍使用完整的当天日期。
  if (cfg.dateFilter) tags = tags.slice(0, -(cfg.dateFilter.length + 1));
  return JSON.stringify(['c2', host, logicalRange(cfg), tags, cfg.bandLo, cfg.bandHi,
    cfg.minW, !!cfg.customOn, !!(cfg.tags.length && !useTags)]);
}

// 对象插入顺序即 LRU；命中后移动到末尾，持久化后仍保序。每次访问都裁剪，
// 而非只在新增时裁剪；非本 schema 的旧键/旧数字页码也会被清掉。
function trimCursors(map, cap) {
  Object.keys(map).forEach(k => {
    if (k.indexOf('["c2",') !== 0 || !map[k] || typeof map[k] !== 'object') delete map[k];
  });
  const keys = Object.keys(map);
  keys.slice(0, Math.max(0, keys.length - cap)).forEach(k => { delete map[k]; });
}

function touchCursor(map, key, value, cap) {
  delete map[key];
  map[key] = value;
  trimCursors(map, cap);
  return value;
}

function searchState(pool, cfg) {
  if (pool.cursorSchema !== CURSOR_SCHEMA) {
    pool.ranges = {};
    pool.queryPages = {};
    delete pool.page;
    delete pool.plan;
    pool.cursorSchema = CURSOR_SCHEMA;
  }
  if (!pool.ranges || typeof pool.ranges !== 'object' || Array.isArray(pool.ranges)) pool.ranges = {};
  if (!pool.queryPages || typeof pool.queryPages !== 'object' || Array.isArray(pool.queryPages)) pool.queryPages = {};
  trimCursors(pool.ranges, MAX_RANGE_CURSORS);
  trimCursors(pool.queryPages, MAX_QUERY_CURSORS);
  const key = queryCursorKey(konachanHostFor(cfg), cfg, true);
  return touchCursor(pool.ranges, key, pool.ranges[key] || { page: 1, plan: null }, MAX_RANGE_CURSORS);
}

function pageCapFor(cfg) {
  return cfg.monthLock ? 14 : 40;   // 只对顺序翻页（随机/权重）有意义；人气档不用游标
}

function truncated(cfg) {
  return !!(cfg && cfg.ctr && cfg.ctr.trunc);
}

function pastDeadline(cfg) {
  return !!(cfg && cfg.deadline) && Date.now() > cfg.deadline;
}

function isRandomLike(cfg) {
  return cfg.sort === 'random' || cfg.sort === 'weight';
}

// 库尽时按「最久没出现过」轮换：history 是从旧到新排的，所以从头扫就是 LRU 顺序。
// 注意 history 是全尺寸共用的，这里必须按当前尺寸的画幅/分级再筛一遍，
// 否则方图槽位可能被一张横图占掉。
function recycleFromHistory(history, shown, badSet, cached, cfg) {
  const holdId = cached && (cached.uid || cached.id) ? String(cached.uid || cached.id) : '';
  const curFilter = filterSig(cfg);
  for (let i = 0; i < history.length; i++) {
    const id = String(history[i]);
    if (id === holdId || badSet.has(id)) continue;
    const raw = shown[id];
    if (!raw) continue;                    // 元数据被裁掉了，没法再显示
    const it = expandShown(id, raw);
    if (!it || !it.sample) continue;
    // history 是全尺寸共用、换标签也不会清空，所以回放前必须确认这张是
    // 「按当前这套筛选条件」收进来的：否则冷门标签库尽后会轮换出跟 TAGS
    // 毫不相干的图，还会绕过排除项和最小短边。
    // 当初是「丢掉用户标签」那一档抓来的图，现在用户设了标签就不该回放
    if (it.meta && it.meta.tf && cfg.tagsJoined) continue;
    if (it.f !== undefined && it.f !== curFilter) continue;
    if (it.rl !== undefined && it.rl !== cfg.ratioLabel) continue;
    // 旧格式条目没有 x（当初是否走放宽档）→ 按粗分档放行，
    // 否则它们永远过不了严格 band，等于整批历史图作废
    if (!fitsCfg(it, cfg, it.x === undefined ? true : !!it.x)) continue;
    if (it.rating && cfg.ratingAllowed.indexOf(it.rating) < 0) continue;
    return it;
  }
  return null;
}

// shown 存的是压缩结构 {s,w,h,i,r,l,d}；旧版本存的是完整字段，两种都要能读
function expandShown(uid, raw) {
  const sample = raw.s || raw.sample;
  if (!sample) return null;
  // d=1 → konachan.com（含 q/e），d=0 → konachan.net（纯净镜像）；
  // 旧格式没有 d，用当初存的 site 判断。以前这里写成「不是 .com 就 .com」，
  // 回放 .net 的图时 referer 和角标域名都会错。
  const adult = raw.d !== undefined ? Number(raw.d) === 1 : raw.site === 'konachanR18';
  const id = raw.i || raw.id || 0;
  return {
    uid,
    id,
    site: adult ? 'konachanR18' : 'konachan',
    sample,
    // 压缩结构不带 page，按 id 拼回原帖（旧格式直接沿用）
    page: raw.page || (id ? 'https://' + (adult ? 'konachan.com' : 'konachan.net') + '/post/show/' + id : ''),
    sampleW: raw.w || raw.sampleW || 0,
    sampleH: raw.h || raw.sampleH || 0,
    minSide: raw.m || raw.minSide || 0,
    sampleSize: raw.z ? raw.z * 1024 : (raw.sampleSize || 0),
    created: raw.t || raw.created || 0,
    rating: raw.r || raw.rating || '',
    rl: raw.l !== undefined ? raw.l : raw.rl,
    f: raw.f,
    x: raw.x,
    hasPd: raw.p !== undefined,     // 新格式才记了「抓取时的时段」（0 = 不限）
    meta: { pd: raw.p || 0, rl: raw.x ? 1 : 0, tf: raw.g ? 1 : 0 }
  };
}

// sample 一律压到长边 1500，横图短边只有 844 左右；
// 所以「最小短边」必须按**原图**算，否则默认 1024 会把 2/3 的正常图筛掉。
function shortSideOf(it) {
  if (it.minSide) return Number(it.minSide) || 0;
  const ow = Number(it.width) || 0, oh = Number(it.height) || 0;
  if (ow && oh) return Math.min(ow, oh);
  // 拿不到原图尺寸就返回 0（= 未知，跳过这项检查），
  // 绝不能用 sample 尺寸顶替：sample 长边一律 1500，横图短边只有 ~900，会被 MIN_W 全筛掉
  return 0;
}

function fitsCfg(it, cfg, ratioLoose) {
  if (it.rating && cfg.ratingAllowed.indexOf(it.rating) < 0) return false;
  if (cfg.ratioMode === 'band') {
    const ar = it.sampleW && it.sampleH ? it.sampleW / it.sampleH : 0;
    // ratioLoose = 这张图当初是按「画幅退回粗分档」抓到的：它的比例本来就落在严格 band 之外，
    // 回放时要按粗分档判，否则永远过不了、库尽后就卡死
    const b = ratioLoose ? BAND_LOOSE[cfg.ratioLabel] : null;
    const lo = b ? b[0] : cfg.bandLo, hi = b ? b[1] : cfg.bandHi;
    if (ar && (ar < lo || ar > hi)) return false;
  }
  const shortSide = shortSideOf(it);
  if (shortSide && shortSide < cfg.minW) return false;
  if (it.sampleSize && it.sampleSize / 1024 > HARD_LIMIT_KB) return false;
  // 时段：按「当初抓这张图时的时段」判，而不是当前设置。
  // 放宽链抓到的是 date:>6年 甚至不限，用当前的「三个月内」去复检会把它们全筛掉，
  // 库尽后回放池就被清空（这也正是「回放池空 → 不上锁 → 每次刷 12 个请求」的诱因之一）。
  // meta.pd = 抓取时的时段天数，0 表示「不限」。旧条目没有这个字段，退回当前设置。
  if (cfg.matureAt && it.created && it.created * 1000 > cfg.matureAt) return false;
  if (it.created) {
    let pd = it.hasPd ? (it.meta && it.meta.pd || 0) : effPeriod(cfg);
    // v8.4 权重短时段实际只有成熟期上限，却误存 p=1/7。
    // 这些下限与成熟期不可能同时成立，按原查询语义读作不限下限。
    if (cfg.matureAt && pd > 0 && pd <= MATURE_DAYS) pd = 0;
    if (pd > 0) {
      const lo = Date.now() - pd * 86400000;
      if (it.created * 1000 < lo) return false;
    }
  }
  return true;
}

// 按月切块时把月份区间上限压到成熟期之前；整月都被吃掉就返回 null（跳过这个月）
function clipRange(cfg, rg) {
  if (!cfg.matureAt) return rg;
  const hi = ymdDaysAgo(MATURE_DAYS);
  const to = rg.to < hi ? rg.to : hi;
  if (rg.from > to) return null;
  return { from: rg.from, to };
}

function userTagParts(cfg, useTags) {
  if (!(useTags && cfg.tags.length)) return [];
  // Moebooru：普通标签空格分隔是 AND；每个普通标签加 ~ 后是并集（任意一个命中）。
  // 只排除源码里的元标签，不能见冒号就排除：re:zero... 这类是真实标签。
  // -排除、已有 ~、通配符也保持原样。
  const META = /^(?:[qse]$|(?:ratio|unlocked|deleted|ext|user|sub|vote|fav|md5|rating|width|height|mpixels|score|source|id|date|pool|parent|order|change|holds|pending|shown|limit):)/i;
  const isPlain = t => !/^[~-]/.test(t) && !META.test(t) && t.indexOf('*') < 0;
  const useOr = cfg.tagsOr && cfg.tags.filter(isPlain).length > 1;
  return cfg.tags.map(t => useOr && isPlain(t) ? '~' + t : t);
}

function buildTagString(cfg, useTags) {
  // Konachan 的 order:random 叠日期区间是正常的（每次请求重新随机、返回满 100 条），
  // 不像 yande.re 那样会退化成 0~3 条，所以不需要换 order:date 绕。
  // 人气档走 order:score；不能发 order:popular —— Konachan/Moebooru 没有这个 order（会被忽略）。
  const orderName = cfg.sort === 'weight' ? 'random'
    : (cfg.sort === 'popular' ? 'score' : (cfg.sort || 'random'));
  const parts = ['order:' + orderName];   // 必须第一个，否则排序失效
  parts.push(...userTagParts(cfg, useTags));
  if (cfg.ratingTag) parts.push(cfg.ratingTag);
  if (cfg.dateFilter) parts.push(cfg.dateFilter);
  return parts.join(' ');
}

function effPeriod(cfg) {
  // 人气档有独立的有效时段（上限 180 天），回放/角标都以它为准
  if (cfg.sort === 'popular') return cfg.popularPeriodDays || 0;
  // date:<... 只有上限，不可把用户选择的 1/7 天写成实际下限。
  return cfg.dateFilter && !/^date:</.test(cfg.dateFilter) ? (cfg.periodDays || 0) : 0;
}

// 严格档位 = 用户设置的原始条件
function strictMeta(cfg) {
  return { pd: effPeriod(cfg), rl: 0, tf: 0 };
}

function sameMeta(a, b) {
  if (!a || !b) return false;
  return (a.pd || 0) === (b.pd || 0) && (a.rl ? 1 : 0) === (b.rl ? 1 : 0) && (a.tf ? 1 : 0) === (b.tf ? 1 : 0);
}

// 把档位还原成一次查询配置
function variantCfg(cfg, meta) {
  const c = Object.assign({}, cfg);
  const pd = meta.pd || 0;
  if (pd !== effPeriod(cfg) && !cfg.monthLock) {
    c.periodDays = pd;
    c.dateFilter = dateFilterFor(pd, c.matureAt);
  }
  if (meta.rl) {
    c.customOn = false;
    c.bandLo = BAND_LOOSE[cfg.ratioLabel] ? BAND_LOOSE[cfg.ratioLabel][0] : 0;
    c.bandHi = BAND_LOOSE[cfg.ratioLabel] ? BAND_LOOSE[cfg.ratioLabel][1] : 99;
  }
  return c;
}

// 依次尝试的档位序列：
//   上次成功的档位（月切块时只放宽画幅/标签，不改日期）
//   → 严格 → 去标签（仅设了标签时）→ 粗分档（仅开了自定义容忍时）
//   → 时段阶梯「最多 3 档」（时段已经很长时可能只有 1 档，periodDays=2190 时是 0 档）
//     + 时段兜底「放宽到不限」（仅当有时段过滤、且没走月切块时才加；权重档仍保留 14 天成熟期）
function buildAttempts(cfg, plan) {
  const strict = strictMeta(cfg);
  const withTags = cfg.tags.length > 0;
  const list = [];

  // 上次刷新成功的档位先试一次（避免每次刷新都重走整条链）。
  // 注意：月切块时这条仍然保留，但 variantCfg 里不再改写 dateFilter
  // （否则第一档就查了整个放宽时段、当前块却被消耗掉了）。
  if (plan && !sameMeta(plan, strict)) {
    list.push({ cfg: variantCfg(cfg, plan), useTags: !plan.tf, meta: plan });
  }
  list.push({ cfg, useTags: true, meta: strict });
  if (cfg.tags.length) list.push({ cfg, useTags: false, meta: Object.assign({}, strict, { tf: 1 }) });
  if (cfg.customOn) list.push({ cfg: variantCfg(cfg, Object.assign({}, strict, { rl: 1 })), useTags: withTags, meta: Object.assign({}, strict, { rl: 1 }) });
  // 标签 + 画幅同时过窄时，光有「去标签」「放宽画幅」两档各试一次都拿不到结果 → 补一个组合档
  if (cfg.tags.length && cfg.customOn) {
    list.push({
      cfg: variantCfg(cfg, Object.assign({}, strict, { rl: 1 })),
      useTags: false,
      meta: Object.assign({}, strict, { tf: 1, rl: 1 })
    });
  }

  // 时段阶梯：保住评分
  if (effPeriod(cfg) > 0 && !cfg.monthLock) {
    const days = PERIOD_LADDER.filter(d => d > (cfg.periodDays || 0));
    days.slice(0, 3).forEach(d => {
      list.push({
        cfg: Object.assign({}, cfg, { dateFilter: dateFilterFor(d, cfg.matureAt), periodDays: d }),
        useTags: withTags, meta: Object.assign({}, strict, { pd: d })
      });
    });
    list.push({
      cfg: Object.assign({}, cfg, { dateFilter: dateFilterFor(0, cfg.matureAt), periodDays: 0 }),
      useTags: withTags, meta: Object.assign({}, strict, { pd: 0 })
    });
  }
  // 去重：上次成功的 plan 档位常常与后面的固定档（如 rl / tf+rl）完全相同，
  // 重复出现会把同一请求打两遍、白占 SEARCH_BUDGET
  const seenKeys = new Set();
  return list.filter(a => {
    const m = a.meta || {};
    const key = [m.pd || 0, m.rl ? 1 : 0, m.tf ? 1 : 0, a.useTags ? 1 : 0].join('|');
    if (seenKeys.has(key)) return false;
    seenKeys.add(key);
    return true;
  });
}

async function search(ctx, cfg, page, plan, skipSet, historySet, hostOrder) {
  const hosts = hostOrder || hostsFor(cfg);
  const pg = Math.max(1, page | 0);
  // 单次 search() 的上限 = 一条完整放宽链的档位数。
  // 不能按「全局剩余」来算：热度是顺序翻页，一次补袋要翻好几页，
  // 平摊之后后面的页直接没预算了（实测唯一图从 690 掉到 315）。
  // 全局上限由 cfg.req 在 call() 里兜（每次渲染最多 MAX_REQ_PER_RENDER 个请求）。
  let budget = SEARCH_BUDGET;
  let lastErr = null;
  let rateLimited = false;
  const okHosts = [];

  const stalePool = [];        // 这一档有图、但全被防重复窗口挡住了 → 当作「库尽」，往下放宽
  let maxRaw = 0;              // 本次 search() 内、各档里「源站回了多少条」的最大值（过滤前）

  const call = async (c, useTags, hostList) => {
    // tf = 这次查询是否把用户标签丢了（没有标签时不算丢）
    const tfDropped = (cfg.tags.length > 0 && !useTags) ? 1 : 0;
    const sent = { pd: effPeriod(c), rl: c.customOn ? 0 : (cfg.customOn ? 1 : 0), tf: tfDropped };
    for (let i = 0; i < hostList.length; i++) {
      const remain = remainingMs(c);
      const capped = c.req && c.req.n >= MAX_REQ_PER_RENDER;
      if (budget <= 0 || remain <= 1500 || capped) {
        if (c.ctr) c.ctr.trunc = true;       // 不是「没图了」，是没预算了
        return { items: [] };
      }
      if (c.req) c.req.n++;
      budget--;
      const host = hostList[i];
      const cc = Object.assign({}, c, { timeoutOverride: Math.min(c.metaTimeoutMs || META_TIMEOUT_MS, remain - 500) });
      // 每个实际查询（日期块、标签降档、画幅降档、源）独立游标。
      // 不把严格档的第 N 页借给另一个日期范围/放宽档。
      const queryKey = queryCursorKey(host, cc, useTags);
      const cursors = c.queryPages;
      let cursor = null;
      if (cursors && !isRandomLike(c)) {
        trimCursors(cursors, MAX_QUERY_CURSORS);
        cursor = touchCursor(cursors, queryKey, cursors[queryKey] || { page: 1 }, MAX_QUERY_CURSORS);
      }
      const actualPage = isRandomLike(c) ? 1 : (cursor ? Math.max(1, Math.min(pageCapFor(c), cursor.page | 0)) : pg);
      const url = HOSTS[host] + '?tags=' + encodeURIComponent(buildTagString(cc, useTags)) + '&limit=100&page=' + actualPage;
      try {
        const data = await fetchJson(ctx, url, cc);
        // 真空页（不是本地过滤后为空）和页上限都回绕；成功有原始数据才前进。
        // 网络/HTTP 失败保留原页，不能跳过尚未成功读取的进度。
        if (cursor) cursor.page = !data.length || actualPage >= pageCapFor(c) ? 1 : actualPage + 1;
        const rawLen = Array.isArray(data) ? data.length : 0;    // 源站回了几条（过滤前）
        if (rawLen > maxRaw) maxRaw = rawLen;
        const items = normalize(data, host, sent)
          .filter(it => passesFilter(it, c) && !(skipSet && skipSet.has(String(it.uid))));   // 下不来的图当不存在，好让放宽链继续往下走（注意键是 uid/md5，不是 post id）
        okHosts.push(host);
        if (!items.length) continue;
        const fresh = historySet ? items.filter(it => !historySet.has(String(it.uid))) : items;
        if (fresh.length) return { items, fresh, host, meta: sent, raw: rawLen };
        stalePool.push.apply(stalePool, items);   // 全看过 → 记下来兜底，同时让链继续降档
      } catch (e) {
        lastErr = e;              // 某个源挂了 → 试下一个
        if (e && (e.status === 429 || e.status === 403)) { rateLimited = true; return { items: [] }; }   // 限流/被拒就别再连环请求（放宽链每档都打只会更糟）
      }
    }
    return { items: [] };
  };

  const attempts = cfg.lightRetry ? buildAttempts(cfg, plan).slice(0, 1) : buildAttempts(cfg, plan);
  const reachable = () => (okHosts.length ? Array.from(new Set(okHosts)) : hosts);

  for (let i = 0; i < attempts.length; i++) {
    if (budget <= 0 || rateLimited || pastDeadline(cfg)) break;
    const a = attempts[i];
    // 前两档正常试，之后按「已确认连通的主机」继续降档（现在只有 Konachan 单源，两者等价）
    const hostList = i <= 1 ? hosts : reachable();
    const r = await call(a.cfg, a.useTags, hostList);
    if (r.items.length) {
      return {
        items: r.items, fresh: r.fresh, host: r.host, ok: true,
        // 取本次 search 内跨档的最大值：第一档回 100 条全看过、第二档只回 3 条新鲜图时，
        // 块其实很厚，用当档的 3 条会低估
        raw: Math.max(r.raw || 0, maxRaw),
        meta: r.meta,
        plan: sameMeta(r.meta, strictMeta(cfg)) ? null : r.meta
      };
    }
  }
  // 只要有源正常回过（哪怕 0 条），就不算失败；偶发超时不该让整个组件显示「加载失败」
  if (lastErr && (okHosts.length === 0 || rateLimited)) throw lastErr;
  return { items: [], fresh: [], stale: stalePool, ok: false, meta: null, plan: null, raw: maxRaw };
}

function remainingMs(cfg) {
  if (!cfg || !cfg.deadline) return Infinity;
  return cfg.deadline - Date.now();
}

async function fetchJson(ctx, url, cfg) {
  const requestDeadline = Math.min(cfg.deadline || Infinity, Date.now() + (cfg.timeoutOverride || cfg.metaTimeoutMs || META_TIMEOUT_MS));
  let resp;
  try {
    resp = await readWithinBudget(() => ctx.http.get(url, {
      headers: { 'Accept': 'application/json', 'User-Agent': 'Egern/YandereWidget ' + SCRIPT_VER },
      timeout: Math.max(0, requestDeadline - Date.now())
    }), cfg, requestDeadline);
  } catch (e) {
    const err = new Error('网络不可达 / 超时');
    err.status = 0;
    err.transient = true;
    err.budget = remainingMs(cfg) <= 0;
    throw err;
  }
  const st = resp.status || 0;
  if (st === 429) { const e = new Error('请求过于频繁（429）'); e.status = 429; throw e; }
  if (st === 403) { const e = new Error('被拒绝（403），稍后再试'); e.status = 403; throw e; }
  if (st >= 400) { const e = new Error('接口 HTTP ' + st); e.status = st; throw e; }
  let body;
  try {
    body = await readWithinBudget(() => resp.json(), cfg, requestDeadline);
  } catch (e) {
    if (e && (e.budget || e.transient)) throw e;
    const err = new Error('接口返回异常');
    err.status = 200;
    throw err;
  }
  if (!Array.isArray(body)) { const e = new Error('接口返回异常'); e.status = 200; throw e; }
  return body;
}

function normalize(list, host, meta) {
  const m = meta || { pd: 0, rl: 0, tf: 0 };
  return list.map(p => {
    const sample = p.sample_url || '';
    const sampleW = Number(p.sample_width) || Number(p.width) || 0;
    const sampleH = Number(p.sample_height) || Number(p.height) || 0;
    const sampleSize = Number(p.sample_file_size) || 0;
    return {
      id: p.id,
      site: host,
      page: 'https://' + (SITE_DOMAIN[host] || 'konachan.com') + '/post/show/' + p.id,
      file: p.file_url || '',
      sample: sample,          // 不用 file_url 兜底：原图直链未登录会被 307 回图片页
      sampleW,
      sampleH,
      sampleSize: sampleSize,   // 只认 sample_file_size；缺失就留 0（未知），别拿原图体积冒充
      width: Number(p.width) || 0,
      height: Number(p.height) || 0,
      rating: p.rating || '',
      created: Number(p.created_at) || 0,
      score: Number(p.score) || 0,
      md5: p.md5 || '',
      creator: p.creator_id || p.author || '',
      parent: p.parent_id || 0,
      srcKey: (() => {
        const m = String(p.source || '').match(/pixiv\.net\/(?:[a-z]{2}\/)?artworks\/(\d+)/i);
        return m ? 'p' + m[1] : '';
      })(),
      // 跨站去重键：同一张画在两站 md5 相同，用它当历史/坏图的 key
      uid: (p.md5 ? 'm' + p.md5 : 'i' + host + '_' + p.id),
      tags: p.tags || '',
      meta: m            // 这批图是按哪个档位抓来的（pd=时段天数 / rl=画幅退回粗分档 / tf=丢了标签）
    };
  }).filter(it => it.id && it.sample);
}

// 画幅按 sample 的实际宽高判断。
// 方图放宽到 0.75~1.35：小组件是 cover 填充，轻微裁切看不出来，
// 但可选素材能多一大截（4:3、5:4、4:5 这些都算方）

// 按 `_` 分段匹配：排除词作为「完整的一段」出现才算命中
//   nipples        → nipples / erect_nipples / puffy_nipples  ✅
//   bra            → braid 不会命中（braid 是整段）           ✅
//   erect_nipples  → erect_nipples 命中（多段也能匹配）        ✅
function hitsExclude(tags, segExcludes, exactExcludes) {
  const tokens = String(tags || '').toLowerCase().split(' ').filter(Boolean);
  if (!tokens.length) return false;
  for (let i = 0; i < exactExcludes.length; i++) {
    if (tokens.indexOf(exactExcludes[i]) >= 0) return true;
  }
  for (let i = 0; i < segExcludes.length; i++) {
    const kw = segExcludes[i];
    if (!kw) continue;
    for (let j = 0; j < tokens.length; j++) {
      const t = tokens[j];
      if (t === kw
        || t.indexOf(kw + '_') === 0
        || t.length > kw.length && t.lastIndexOf('_' + kw) === t.length - kw.length - 1
        || t.indexOf('_' + kw + '_') >= 0) return true;
    }
  }
  return false;
}

function passesFilter(it, cfg) {
  if (it.rating && cfg.ratingAllowed.indexOf(it.rating) < 0) return false;   // 分级兜底
  if ((cfg.excludeSeg.length || cfg.excludeExact.length) && hitsExclude(it.tags, cfg.excludeSeg, cfg.excludeExact)) return false;
  if (cfg.ratioMode === 'band') {
    const ar2 = it.sampleW && it.sampleH ? it.sampleW / it.sampleH : 0;
    if (ar2 && (ar2 < cfg.bandLo || ar2 > cfg.bandHi)) return false;
  }
  const shortSide = shortSideOf(it);                     // 按原图短边算，sample 一律 1500 长边
  if (shortSide && shortSide < cfg.minW) return false;
  if (it.sampleSize && it.sampleSize / 1024 > HARD_LIMIT_KB) return false;
  if (cfg.matureAt && it.created && it.created * 1000 > cfg.matureAt) return false;   // 成熟期兜底

  return true;
}

/* ============================ 选图 ============================ */

// 把「最近 N 天」展开成自然月列表（倒序），用于时段切块
function monthKeys(days) {
  const out = [];
  const now = new Date();
  const oldest = new Date(Date.now() - Math.max(1, days) * 86400000);
  let y = now.getFullYear(), m = now.getMonth();
  for (let i = 0; i < 400; i++) {
    if (y < oldest.getFullYear() || (y === oldest.getFullYear() && m < oldest.getMonth())) break;
    out.push(y + '-' + String(m + 1).padStart(2, '0'));
    m--; if (m < 0) { m = 11; y--; }
  }
  return out;
}

// 按自然季度切块，与持久化的 YYYY-Qn 身份一致。不能按「当前月往前每三个」
// 分组，否则每月边界整个历史块都会平移，同一个逻辑键会指向不同查询范围。
function blockKeys(days) {
  const lo = ymdDaysAgo(Math.max(1, days));
  const hi = ymdDaysAgo(0);
  const now = new Date();
  let y = now.getFullYear(), q = Math.floor(now.getMonth() / 3);
  const out = [];
  for (let i = 0; i < 134; i++) {
    const start = y + '-' + String(q * 3 + 1).padStart(2, '0') + '-01';
    const end = monthRange(y + '-' + String(q * 3 + 3).padStart(2, '0')).to;
    if (end < lo) break;
    const from = start < lo ? lo : start, to = end > hi ? hi : end;
    if (from <= to) out.push({ from, to, label: y + '-Q' + (q + 1) });
    q--; if (q < 0) { q = 3; y--; }
  }
  return out;
}

function monthRange(key) {
  const parts = String(key).split('-');
  const y = Number(parts[0]), m = Number(parts[1]);
  const last = new Date(y, m, 0).getDate();
  return { from: key + '-01', to: key + '-' + String(last).padStart(2, '0') };
}

/* =================== 人气档：多路候选 + RRF 名次融合 =================== */

function popularRangeExpr(fromDays, toDays) {
  const lo = ymdDaysAgo(Math.max(1, fromDays | 0));
  if (!toDays) return 'date:>' + lo;                 // 近 N 天（不含边界日）
  return 'date:' + lo + '..' + ymdDaysAgo(toDays);   // [N 天前 .. M 天前]，边界日归 older 一侧
}

// 成熟路回绕时的起点轮转：1 → 2 → 3 → 1…（配合 +3 跳页，跨 3 轮回绕才能覆盖所有页）
function rotateMatureStart(pp) {
  const ph = ((Number(pp.maturePhase) || 0) + 1) % 3;
  pp.maturePhase = ph;
  return 1 + ph;
}

// 人气档补袋：recent（近 14 天）+ mature（15~180 天，带跳页游标）+ official（官方周榜，仅无标签）
// 三路各取候选并记源站原始名次 → RRF 融合 → 变体/上传者去重 → 按 RRF 加权不放回抽样。
// 严格三路 < 每袋张数时才统一兜底：扩时段 → 去标签 → 放宽画幅，每级 1 个请求、凑够即停。
// 请求：严格最多 POPULAR_STRICT_REQ = 6（含官方榜真实请求，缓存命中不算），兜底最多 3；
// 全程受 MAX_REQ_PER_RENDER 与 18 秒 deadline 约束；不走 search() 的放宽链和游标。
async function refillPopularBag(ctx, cfg, bag, pool, seen, badSet) {
  const out = { requests: 0, added: 0, error: null, status: null };
  const host = konachanHostFor(cfg);
  const days = Math.max(1, cfg.popularPeriodDays || 180);
  const strictPd = days;
  const cand = new Map();          // uid -> { it, ranks:{recent|mature|official|ext|tf|rl: rank} }
  let pp = pool.popular && typeof pool.popular === 'object' ? pool.popular : null;
  if (!pp) pp = { maturePage: 1, officialAt: 0, officialHost: '', officialPeriod: '', officialItems: [] };
  if (!(Number(pp.maturePage) >= 1)) pp.maturePage = 1;
  if (!Array.isArray(pp.officialItems)) pp.officialItems = [];
  pool.popular = pp;

  let lastErr = null;
  let stopAll = false;
  const spent = () => !!(cfg.req && cfg.req.n >= MAX_REQ_PER_RENDER) || pastDeadline(cfg) || remainingMs(cfg) < 1500;
  // 越小越严格：严格 0 < 放宽画幅 1 < 去标签 2 < 扩时段 4；多路同图取最严格那份 meta
  const metaRank = m => (m && m.rl ? 1 : 0) + (m && m.tf ? 2 : 0) + (m && m.pd > strictPd ? 4 : 0);
  const metaOf = (pd, rl, tf) => ({ pd: pd > 0 ? pd : 0, rl: rl ? 1 : 0, tf: tf ? 1 : 0 });

  // 候选入池：名次一律用源站原始位置（过滤掉看过/不合格的也不重新编号，
  // 否则深挖得越深反而越「人气」，逻辑就反了）
  // onlyNew=true（兜底路）：已经在池里的图不再加第二份名次 —— 兜底查询和严格路大量重叠，
  // 再叠加名次会让同一张图因为「被查到的次数多」而虚高，名次就被查询次数污染了。
  // 诊断计数：本轮返回的图里，多少是被「看过/坏图」挡的（k）、多少是被本地筛选挡的（f）
  const stats = { k: 0, f: 0 };
  const counted = new Set();
  const addFrom = (items, path, rankBase, filtCfg, onlyNew) => {
    let added = 0, fresh = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const uid = String(it.uid);
      const first = !counted.has(uid);
      if (badSet.has(uid) || seen.has(uid)) { if (first) { counted.add(uid); stats.k++; } continue; }
      if (!passesFilter(it, filtCfg)) { if (first) { counted.add(uid); stats.f++; } continue; }
      fresh++;   // 本页「合格且没看过」的条数（不管是否已在池里）——低产判定要用它，不能用新增数
      const rank = rankBase + i + 1;
      const cur = cand.get(uid);
      if (!cur) { cand.set(uid, { it, ranks: { [path]: rank } }); added++; continue; }
      if (onlyNew) continue;
      if (!(path in cur.ranks)) cur.ranks[path] = rank;
      if (metaRank(it.meta) < metaRank(cur.it.meta)) cur.it = it;
    }
    return { added, fresh };
  };

  let requests = 0;
  const request = async (url, meta) => {
    if (stopAll || spent()) return null;
    const cc = Object.assign({}, cfg, { timeoutOverride: Math.max(1000, Math.min(cfg.metaTimeoutMs || META_TIMEOUT_MS, remainingMs(cfg) - 500)) });
    cfg.req.n++;
    requests++;
    out.requests = requests;
    try {
      const data = await fetchJson(ctx, url, cc);
      return { raw: data.length, items: normalize(data, host, meta) };
    } catch (e) {
      lastErr = e;
      if (e && (e.status === 429 || e.status === 403)) stopAll = true;   // 限流/拒绝：立刻停所有路
      return { failed: true };
    }
  };
  const pageUrl = (dateExpr, page, useTags) => {
    const c = Object.assign({}, cfg, { dateFilter: dateExpr || '' });
    return HOSTS[host] + '?tags=' + encodeURIComponent(buildTagString(c, useTags)) + '&limit=100&page=' + page;
  };

  // ── ① 严格三路 ──
  const recentExpr = popularRangeExpr(Math.min(MATURE_DAYS, days), 0);
  const matureOn = days > MATURE_DAYS;
  const matureExpr = matureOn ? popularRangeExpr(days, MATURE_DAYS) : '';
  const st = {
    recent: { page: 1, yield: -1, added: -1, dead: false },
    mature: { page: Math.max(1, pp.maturePage | 0), yield: -1, added: -1, dead: !matureOn }
  };
  const strictLeft = () => POPULAR_STRICT_REQ - requests;

  const fetchRecent = async () => {
    if (st.recent.dead || stopAll || strictLeft() <= 0 || spent()) return 0;
    const page = st.recent.page;
    const r = await request(pageUrl(recentExpr, page, true), metaOf(days, 0, 0));
    if (!r) return 0;
    if (r.failed) { st.recent.dead = true; return 0; }
    const rr = addFrom(r.items, 'recent', (page - 1) * 100, cfg);
    st.recent.yield = rr.fresh;
    st.recent.added = rr.added;
    st.recent.page = page + 1;
    if (r.raw < 100 || page >= 3) st.recent.dead = true;   // 新图路每次都从 page=1 起，同一次补袋最多翻 3 页
    return rr.fresh;
  };
  const fetchMature = async () => {
    if (st.mature.dead || stopAll || strictLeft() <= 0 || spent()) return 0;
    const page = st.mature.page;
    const r = await request(pageUrl(matureExpr, page, true), metaOf(days, 0, 0));
    if (!r) return 0;
    if (r.failed) { st.mature.dead = true; return 0; }     // 失败保留原页，下次重试同一页（不能跳过没读到的进度）
    const rr = addFrom(r.items, 'mature', (page - 1) * 100, cfg);
    // 低产判定用「本页合格且没看过」的条数（fresh），不是新增到池里的条数：
    // 否则一页的图大半已被 recent/official 收进池子时，会被误判成「九成看过」而跳页
    const y = rr.fresh;
    st.mature.yield = y;
    st.mature.added = rr.added;
    let next;
    if (r.raw < 100) {
      // 到尾（或空页）：游标回绕并标记本路枯竭。
      // 回绕时轮转起点 1/2/3 —— 以前固定回 1，配 +3 跳页就永远只访问 1,4,7,10…，
      // 2/3 的页永远看不到（标签窄、总页数只有几页时，未看过的图恰好就藏在被跳过的页里）。
      next = rotateMatureStart(pp);
      st.mature.dead = true;
    } else if (y <= 10) next = page + 3;                   // 九成被看过/过滤挡住 → 跳 2 页，不一页页磨历史覆盖区
    else next = page + 1;
    if (next > POPULAR_MATURE_PAGE_CAP) next = rotateMatureStart(pp);
    pp.maturePage = next;
    st.mature.page = next;
    return y;
  };

  // 官方周榜（Moebooru popular_recent：时段内 score 降序、limit 40、不接受标签）
  // 只在没设标签时作加成路；结果缓存 6 小时，host 或 period 变了就重取。
  // 时段要跟着用户的 PERIOD 走：只能选 1d / 1w（Moebooru 只认 1d/1w/1m/1y），
  // 选「一天内」时如果还硬拉 1w，会把 7 天内的图当严格档塞进来，突破时段设置。
  let officialUsed = false;
  const officialPeriod = days <= 1 ? '1d' : '1w';
  const officialUrl = HOSTS[host].replace('/post.json', '/post/popular_recent.json?period=' + officialPeriod);
  // 榜的窗口按 index_timestamp（审核时间）算，可能比投稿时间新；再按投稿时间过滤一次，
  // 保证「一天内/一周内」不会漏进更老的图
  const withinPeriod = it => !it.created || !days || it.created * 1000 >= Date.now() - days * 86400000;
  const addOfficial = items => addFrom((items || []).filter(withinPeriod), 'official', 0, cfg).added;
  const loadOfficial = async () => {
    if (cfg.tags.length) return 0;             // 设了标签就不走这一路（它不认标签，会推无关图）
    const cachedOk = pp.officialHost === host && pp.officialPeriod === officialPeriod
      && Number(pp.officialAt || 0) > 0
      && Date.now() - Number(pp.officialAt) < POPULAR_OFFICIAL_TTL_MS && pp.officialItems.length > 0;
    if (cachedOk) { officialUsed = true; return addOfficial(pp.officialItems); }
    if (stopAll || strictLeft() <= 0 || spent()) return 0;
    const r = await request(officialUrl, metaOf(days, 0, 0));
    if (r && !r.failed) {
      pp.officialItems = r.items.map(it => Object.assign({}, it, { meta: metaOf(days, 0, 0) }));
      pp.officialAt = Date.now();
      pp.officialHost = host;
      pp.officialPeriod = officialPeriod;
      officialUsed = true;
      return addOfficial(r.items);
    }
    // 请求失败：有旧缓存（同 host/同 period）就用旧的加成；没有就跳过这一路，不把整轮判失败
    if (pp.officialItems.length && pp.officialHost === host && pp.officialPeriod === officialPeriod) {
      officialUsed = true;
      return addOfficial(pp.officialItems);
    }
    return 0;
  };

  await fetchRecent();
  if (matureOn && !stopAll) await fetchMature();
  if (!stopAll) await loadOfficial();

  // 去重（同 pixiv 变体 / 同上传者上限）之后的「有效候选数」：
  // 目标数和兜底判定都得按它算 —— 同上传者占多数时 45 张去重后可能只剩几张（人气档 cap=3）
  const dedupeCount = () => {
    const list = Array.from(cand.values()).map(c => {
      let rrf = 0;
      Object.keys(c.ranks).forEach(k => { const w = RRF_W[k] || 0; if (w) rrf += w / (RRF_K + c.ranks[k]); });
      return Object.assign({}, c.it, { rrf });
    }).sort((a, b) => b.rrf - a.rrf);
    return dedupeVariants(list, cfg.variantDedupe, cfg.artistCap).length;
  };

  // ── ② 自适应翻页：凑够 POPULAR_TARGET（3×每袋）未看过候选，或严格 6 个请求用完 ──
  while (dedupeCount() < POPULAR_TARGET && !stopAll && strictLeft() > 0 && !spent()) {
    const canM = !st.mature.dead;
    const canR = !st.recent.dead;
    if (!canM && !canR) break;
    // 先看「真正新增到池里」的条数（added）：fresh 会把已经在池里的重复命中算进去，
    // 只看 fresh 的话一路新增为 0 也可能因重复命中反复被选中、白烧严格预算；
    // added 并列再看 fresh，最后并列优先 mature（供给主力），其次 recent
    const pickM = canM && (!canR
      || st.mature.added > st.recent.added
      || (st.mature.added === st.recent.added && st.mature.yield >= st.recent.yield));
    if (pickM) await fetchMature(); else await fetchRecent();
  }

  // ── ③ 严格档不够每袋张数才统一兜底：扩时段（阶梯 180 → 365）→ 去标签 → 放宽画幅 ──
  // 每级 1 个请求、凑够即停；兜底只收「池里还没有的图」，不给已在池里的图叠加第二份名次
  const baseRange = matureOn ? matureExpr : recentExpr;
  const steps = [];
  // 扩时段的下界用 min(14, days)：设「一天内/一周内」时 mature 没启用，
  // 如果还从 14 天前开始扩，第 2~14 天就永远进不了兜底（日期空洞）
  const extToDays = Math.min(MATURE_DAYS, days);
  [180, 365].filter(d => d > days).forEach(d => {
    steps.push({ path: 'ext', expr: popularRangeExpr(d, extToDays), meta: metaOf(d, 0, 0), useTags: true, filt: cfg });
  });
  if (cfg.tags.length) steps.push({ path: 'tf', expr: baseRange, meta: metaOf(days, 0, 1), useTags: false, filt: cfg });
  if (cfg.customOn) steps.push({ path: 'rl', expr: baseRange, meta: metaOf(days, 1, 0), useTags: true, filt: variantCfg(cfg, metaOf(days, 1, 0)) });
  for (let i = 0; i < steps.length && dedupeCount() < cfg.bagSize && !stopAll && !spent(); i++) {
    const s = steps[i];
    const r = await request(pageUrl(s.expr, 1, s.useTags), s.meta);
    if (!r || r.failed) continue;
    addFrom(r.items, s.path, 0, s.filt, true);
  }

  if (!cand.size) {
    out.error = lastErr || new Error('人气档没有取到新图');
    out.status = lastErr && lastErr.status ? lastErr.status : null;
    out.seenBlocked = stats.k;
    out.filtered = stats.f;
    bag.popularSrc = { seenBlocked: stats.k, filtered: stats.f, req: requests };
    return out;
  }

  // ── ④ RRF 融合 → 按 rrf 降序 → 变体/上传者去重 → 按 rrf 加权不放回抽样 ──
  const list = Array.from(cand.values()).map(c => {
    let rrf = 0;
    Object.keys(c.ranks).forEach(k => { const w = RRF_W[k] || 0; if (w) rrf += w / (RRF_K + c.ranks[k]); });
    return Object.assign({}, c.it, { rrf: Math.round(rrf * 1e5) / 1e5 });
  }).sort((a, b) => b.rrf - a.rrf);
  const maxRrf = list[0].rrf || 1e-9;
  const deduped = dedupeVariants(list, cfg.variantDedupe, cfg.artistCap);
  const sampled = deduped.map(it => {
    // 先归一化到 (0,1]，再取 4 次幂：rrf 绝对值只有 0.01 量级，不归一化抽样会退化；
    // 但只归一化（1 次幂）时 45 张候选的 w 只落在 0.54~1.0，榜首进袋率约 43%、队尾约 26%，
    // 人气偏好大半被随机淹没。4 次幂后榜首约 72%、队尾约 11%，方向才对。
    const ratio = Math.max(0, Math.min(1, it.rrf / maxRrf));
    const w = Math.max(0.05, Math.pow(ratio, 4));
    return { it, key: Math.pow(Math.random(), 1 / w) };
  }).sort((a, b) => b.key - a.key).map(x => x.it);

  const picked = sampled.slice(0, cfg.bagSize);
  // 候选全是子图/变体/同上传者被去重吃光时 picked 可能为空：
  // 这时绝不能把空数组写进袋子（会把上一批旧候选整袋清掉→直接退避回放）
  if (picked.length) {
    bag.items = picked;
    bag.popularAt = Date.now();
  }
  bag.popularSrc = { recent: st.recent.yield, mature: st.mature.yield, official: officialUsed ? 1 : 0, cand: list.length, req: requests, seenBlocked: stats.k, filtered: stats.f };
  out.added = picked.length;
  out.seenBlocked = stats.k;
  out.filtered = stats.f;
  return out;
}

// 人气袋局部重补：新候选排在前面，旧袋里没被看过/判坏的接在后面补足（去重，最多 size 张）
function mergePopularItems(fresh, old, size, seen, badSet) {
  const out = [];
  const have = new Set();
  const push = it => {
    if (!it || !it.uid) return;
    const id = String(it.uid);
    if (have.has(id) || seen.has(id) || badSet.has(id)) return;
    have.add(id);
    out.push(it);
  };
  (fresh || []).forEach(push);
  (old || []).forEach(push);
  return out.slice(0, Math.max(1, Number(size) || 15));
}

// 机会式预补货：在「本来命中缓存、秒回」的那次渲染里，顺手把袋子补一点。
// 显示的还是旧图，用户无感；等到真该换图时，袋里已有货，只剩下载这一步。
async function prefetchBag(ctx, cfg, sig) {
  try {
    const bag = readJSON(ctx, bagKey(cfg)) || {};
    if (bag.sig !== sig) return;
    if (bag.searchRev !== 3) {
      bag.exhaustedAt = 0;
      resetSearchBackoff(bag);
      bag.searchRev = 3;
    }
    const seen = loadSeen(ctx, readJSON(ctx, K.history) || [], readJSON(ctx, K.shown) || null);
    const retries = readRetries(ctx);
    prepareBag(bag, seen, new Set(Object.keys(readBad(ctx))), retries);
    writeJSON(ctx, bagKey(cfg), bag);
    if (Number(bag.nextPrefetchAt || 0) > Date.now()) return;
    // 主搜索正在 403/429 退避期时不要预补货（否则每 10 分钟仍会发 1 个请求，
    // 成功还会把主退避清掉 —— 等于绕过了限流退避）
    if (Number(bag.nextSearchAt || 0) > Date.now()) return;
    const size = cfg.bagSize || 50;
    // 只在袋子空了才补（不是「少于一半」）：把离线成本压到最少次数
    if (Array.isArray(bag.items) && bag.items.length > 0) return;
    // 「人气」是独立三路补袋、「随机/权重」是固定首页，都不走这里的单页预补货：
    // 会永远只补第 2 页 → 直接跳过预补货，交给主流程按 pool.page 正常翻。
    if (!isRandomLike(cfg)) return;

    const badSet = new Set(Object.keys(readBad(ctx)));
    Object.keys(retries).forEach(id => { if (retries[id].nextAt > Date.now()) badSet.add(id); });
    // 轻量模式：最多 1 档 1 页 4 秒 —— 缓存命中那次渲染最多多花 4 秒，通常就是 5 毫秒
    let c = Object.assign({}, cfg, { lightRetry: true, metaTimeoutMs: 4000 });
    let shiftedBlock = null;
    if (cfg.monthSlice && cfg.periodDays > 0 && !bag.noMonth) {
      const blocks = (Array.isArray(bag.blocks) && bag.blocks.length) ? bag.blocks : shuffleArr(blockKeys(cfg.periodDays));
      while (blocks.length && !clipRange(cfg, blocks[0])) blocks.shift();   // 跳过被成熟期吃掉的块
      const blk = blocks.shift();            // 真正用掉这一块（以前只读 blocks[0]，永远补同一块）
      shiftedBlock = blk;
      const rg = blk ? clipRange(cfg, blk) : null;
      if (rg) {
        c = Object.assign({}, c, { dateFilter: 'date:' + rg.from + '..' + rg.to, monthLock: true });
        bag.blocks = blocks;
      } else {
        bag.blocks = blocks;
      }
    }
    // 随机/权重：order:random 本身每次都不重样，固定首页即可（与主流程一致）
    const page = 1;
    // plan 跟主流程共用 pool.plan（以前各读各的，放宽档位不共享）
    const poolKey = K.pool + cfg.ratioLabel;
    let pool = readJSON(ctx, poolKey) || {};
    if (pool.sig !== sig) pool = { plan: null, sig };   // 换配置（或旧对象没有 sig）后，旧的放宽档位不能再用

    const state = searchState(pool, c);
    let res;
    try {
      res = await search(ctx, c, page, state.plan, badSet, seen, null);
    } catch (e) {
      if (shiftedBlock) bag.blocks.unshift(shiftedBlock);
      // 403/429 也按主流程的档位暂停预补货（20 / 30 分钟起），不要 5 分钟后又去撞限流
      const st = e && e.status;
      bag.nextPrefetchAt = Date.now() + (st === 429 ? 30 : st === 403 ? 20 : 5) * 60000;
      writeJSON(ctx, bagKey(cfg), bag);
      throw e;
    }
    if (truncated(cfg) && shiftedBlock) bag.blocks.unshift(shiftedBlock);
    if (!res.ok || !res.items.length) {
      bag.nextPrefetchAt = Date.now() + 5 * 60000;
      writeJSON(ctx, bagKey(cfg), bag);   // 块已经 shift 掉了，不写回下次还会重试同一块
      return;                             // 轻量失败只暂停预补货五分钟，不影响主搜索
    }
    // 成功才记时间戳（失败也记的话，10 分钟窗口等于白烧）
    ctx.storage.set(K.lastPrefetch + cfg.ratioLabel, String(Date.now()));
    // 先剔看过/坏图再去重：否则同上传者上限会被「已经看过的图」占掉名额
    const add = dedupeVariants(
      res.items.filter(it => !seen.has(String(it.uid)) && !badSet.has(String(it.uid))),
      cfg.variantDedupe, cfg.artistCap);
    const have = new Set((bag.items || []).map(it => String(it.uid)));
    const merged = (bag.items || []).concat(add.filter(it => !have.has(String(it.uid))));
    bag.items = (cfg.weighted ? weightedShuffle(merged, cfg.weightK) : shuffleArr(merged)).slice(0, size);
    bag.sig = sig;
    if (bag.items.length) { bag.exhaustedAt = 0; bag.nextPrefetchAt = 0; resetSearchBackoff(bag); } else bag.nextPrefetchAt = Date.now() + 5 * 60000;  // 补到新货，不能继续被旧冷却挡住
    bag.searchRev = 3;
    writeJSON(ctx, bagKey(cfg), bag);
    if (res.plan !== undefined) {
      state.plan = res.plan || null;
      pool.sig = sig;
      writeJSON(ctx, poolKey, pool);
    }
  } catch (e) { /* 预补货失败不影响本次渲染 */ }
}

// 同一个画师常一次上传一整套（草稿/差分/裁切），md5 不同但看起来一样。
// 这里按「同 pixiv 作品 / 父子变体」筛，另外限制「一袋里同一画师最多 N 张」（N 按排序取 8/6/8）。
function dedupeVariants(list, doVariant, artistCap) {
  const srcSeen = {};
  const artistSeen = {};
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    if (doVariant) {
      if (it.parent) continue;                    // 子图（同一张画的变体）直接跳过
      if (it.srcKey) {
        if (srcSeen[it.srcKey]) continue;         // 同一 pixiv 作品只留一张
        srcSeen[it.srcKey] = 1;
      }
    }
    const cap = Number(artistCap) || 0;
    if (cap > 0) {
      const who = String(it.creator || '');
      if (who) {
        const n = artistSeen[who] || 0;
        if (n >= cap) continue;                   // 一袋里每个画师最多 N 张（Konachan 有人单月上传 400+）
        artistSeen[who] = n + 1;
      }
    }
    out.push(it);
  }
  return out;
}

// Fisher-Yates 洗牌
// 加权洗牌（Efraimidis–Spirakis）：每张按 w=(score+1)^k 生成 key，取 key 最大的排前面。
// 等效「不放回按权重抽样」：高分更容易靠前，低分不会消失，池子大小不变。
function weightedShuffle(arr, k) {
  const kk = Number.isFinite(k) ? k : 0.4;
  return arr
    .map(it => {
      const w = Math.pow(Math.max(0, Number(it.score) || 0) + 1, kk);
      return { it, key: Math.pow(Math.random(), 1 / w) };
    })
    .sort((a, b) => b.key - a.key)
    .map(x => x.it);
}

function shuffleArr(arr) {
  const a = (arr || []).slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

/* ============================ 下载 ============================ */

// WebP 必须验完整文件头：'RIFF' + 第 9~12 字节 'WEBP'。
// 只看偏移 8 处的 'W''E' 会把任意在那儿恰好是 'WE' 的非图片文件误判成 WebP。
function isWebP(bytes) {
  return bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
}

async function download(ctx, url, cfg, referer) {
  // 给写缓存、历史和构建组件预留 500ms；此边界耗尽也按预算退出。
  cfg = Object.assign({}, cfg, { deadline: cfg.deadline ? cfg.deadline - 500 : undefined });
  // 只补裸空格/非 ASCII，不做 decodeURI→encodeURI：
  // 那一步会把 %28 %29（括号）、%21（!）解成字面量，图床就认不出文件、307 跳回图片页
  const safeUrl = String(url || '').trim()
    .replace(/ /g, '%20')
    .replace(/[^\x21-\x7e]+/g, m => encodeURIComponent(m));
  // 按剩余预算裁超时；剩余不足 1.5 秒就别再起请求了（原来用 max(4000, …) 兜底，
  // 剩余预算很少时反而会把总截止时间往后拖）
  const left = remainingMs(cfg);
  if (left < 1500) {
    const e = new Error('图片下载超时');
    e.status = 0;
    e.budget = true;        // 不是这张图的问题，是总预算用完了
    throw e;
  }
  const requestDeadline = Math.min(cfg.deadline || Infinity, Date.now() + (cfg.dlTimeoutMs || IMG_TIMEOUT_MS));
  let resp;
  try {
    resp = await readWithinBudget(() => ctx.http.get(safeUrl, {
      headers: { 'Referer': referer || 'https://konachan.com/', 'User-Agent': IMG_UA },
      timeout: Math.max(0, requestDeadline - Date.now())
    }), cfg, requestDeadline);
  } catch (e) {
    const err = new Error('图片下载超时');
    err.status = 0;
    err.transient = true;
    err.kind = 'transport';
    err.budget = remainingMs(cfg) <= 0;
    throw err;
  }
  const st = resp.status || 0;
  if (st === 429) { const e = new Error('图床限流'); e.status = 429; throw e; }
  if (st >= 400) { const e = new Error('图片 HTTP ' + st); e.status = st; throw e; }

  // 有 Content-Length 就先判体积：超限直接跳过，不必把整个 body 拉下来
  const declared = (() => {
    try {
      const h = resp.headers;
      if (!h) return 0;
      if (typeof h.get === 'function') return Number(h.get('content-length')) || 0;
      return Number(h['content-length'] || h['Content-Length']) || 0;
    } catch (e) { return 0; }
  })();
  if (declared > HARD_LIMIT_KB * 1024) {
    const e = new Error('图片超过 ' + HARD_LIMIT_KB + 'KB');
    e.status = 413;
    throw e;
  }

  // 没有 Content-Length（分块传输）时上面的预检拦不住：改流式读，一超上限就 cancel。
  // 环境不支持 resp.body.getReader 时自动退回 arrayBuffer。
  let buf = null;
  if (resp.body && typeof resp.body.getReader === 'function') {
    const reader = resp.body.getReader();
    const chunks = [];
    let received = 0, over = false;
    try {
      for (;;) {
        const { done, value } = await readWithinBudget(() => reader.read(), cfg, requestDeadline, () => reader.cancel());
        if (done) break;
        received += value.byteLength;
        if (received > HARD_LIMIT_KB * 1024) {
          over = true;
          try { Promise.resolve(reader.cancel()).catch(() => {}); } catch (_) {}
          break;
        }
        chunks.push(value);
      }
    } catch (e) {
      if (e && (e.budget || e.status === 413)) throw e;
      const err = new Error('图片下载中断');
      err.status = 0;
      err.transient = true;
    err.kind = 'transport';
      throw err;
    } finally {
      try { reader.releaseLock(); } catch (_) {}
    }
    if (over) {
      const e = new Error('图片超过 ' + HARD_LIMIT_KB + 'KB');
      e.status = 413;
      throw e;
    }
    const all = new Uint8Array(received);
    let off = 0;
    for (const ch of chunks) { all.set(ch, off); off += ch.byteLength; }
    buf = all.buffer;
  } else {
    try {
      buf = await readWithinBudget(() => resp.arrayBuffer(), cfg, requestDeadline);
    } catch (e) {
      if (e && e.budget) throw e;
      const err = new Error('图片下载中断');
      err.status = 0;
      err.transient = true;
      err.kind = 'transport';
      throw err;
    }
  }
  const bytes = new Uint8Array(buf);
  if (bytes[0] === 0x3c) {          // '<' → 被重定向到图片页/风控页，多半是限流，不是这张图坏了
    const e = new Error('图床限流了，稍后重试');
    e.status = 0;
    e.transient = true;
    e.kind = 'content';
    throw e;
  }
  const looksImage = (bytes[0] === 0xff && bytes[1] === 0xd8)
    || (bytes[0] === 0x89 && bytes[1] === 0x50)
    || (bytes[0] === 0x47 && bytes[1] === 0x49)
    || isWebP(bytes);
  if (bytes.byteLength < 1024) {
    const e = new Error('图片内容异常（响应过短）');
    e.status = 0;
    e.transient = true;
    e.kind = 'content';              // 多半是错误页/被截断，重试一次再看
    throw e;
  }
  if (!looksImage) {
    // 内容不是图片（风控页/报错页/少见格式）——和「响应过短」一样按暂时性处理：
    // 重试一次不行就只在本轮排除，不写 7 天黑名单
    const e = new Error('图片内容异常');
    e.status = 0;
    e.transient = true;
    e.kind = 'content';
    throw e;
  }
  if (bytes.byteLength / 1024 > HARD_LIMIT_KB) {
    const e = new Error('图片超过 ' + HARD_LIMIT_KB + 'KB');
    e.status = 413;
    throw e;
  }
  return { url: safeUrl, dataUri: `data:${detectMime(bytes)};base64,${toBase64(bytes)}`, bytes: bytes.byteLength };
}

function detectMime(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png';
  if (bytes[0] === 0x47 && bytes[1] === 0x49) return 'image/gif';
  if (isWebP(bytes)) return 'image/webp';
  return 'image/jpeg';
}

function toBase64(bytes) {
  const CHUNK = 0x2000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const end = Math.min(i + CHUNK, bytes.length);
    let part = '';
    for (let j = i; j < end; j++) part += String.fromCharCode(bytes[j]);
    bin += part;
  }
  return btoa(bin);
}

// HTTP 响应头和全部响应体共享同一绝对截止时间，不为每个 chunk 重置超时。
async function readWithinBudget(read, cfg, requestDeadline, cancel) {
  const ms = Math.min(remainingMs(cfg), requestDeadline - Date.now());
  const cancelRead = () => {
    if (cancel) { try { Promise.resolve(cancel()).catch(() => {}); } catch (_) {} }
  };
  const timeoutError = () => {
    const e = new Error('响应体读取超时');
    e.status = 0;
    e.transient = true;
    e.budget = remainingMs(cfg) <= 0;
    return e;
  };
  const checkDeadline = () => {
    if (remainingMs(cfg) <= 0 || Date.now() >= requestDeadline) {
      cancelRead();
      throw timeoutError();
    }
  };
  if (ms <= 0) { cancelRead(); throw timeoutError(); }
  // 旧运行时没有 timer 时，HTTP 层负责头超时，正文完成后复核同一截止时间。
  if (typeof setTimeout !== 'function' || typeof clearTimeout !== 'function' || !Number.isFinite(ms)) {
    const value = await read();
    checkDeadline();
    return value;
  }
  let timer;
  try {
    const value = await Promise.race([
      Promise.resolve().then(() => { checkDeadline(); return read(); }),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          cancelRead();
          reject(timeoutError());
        }, Math.max(1, ms));
      })
    ]);
    checkDeadline();
    return value;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function resetSearchBackoff(bag) {
  bag.searchMisses = 0;
  bag.nextSearchAt = 0;
}
function deferSearch(bag, status) {
  // 不叠加同一轮已经设置的退避；五分钟起，最多两小时。
  if (Number(bag.nextSearchAt || 0) > Date.now()) return;
  bag.searchMisses = Math.min(6, (Number(bag.searchMisses) || 0) + 1);
  const base = status === 429 ? 30 : status === 403 ? 20 : 5;
  bag.nextSearchAt = Date.now() + Math.min(120, base * Math.pow(2, bag.searchMisses - 1)) * 60000;
}
function readRetries(ctx) {
  const raw = readJSON(ctx, K.retry) || {};
  const out = {};
  Object.keys(raw).filter(k => raw[k] && Number.isFinite(raw[k].at) && Date.now() - raw[k].at < 7 * 86400000)
    .sort((a, b) => raw[b].at - raw[a].at).slice(0, 1200).forEach(k => { out[k] = raw[k]; });
  return out;
}
function noteRetry(ctx, uid, error) {
  const retries = readRetries(ctx), id = String(uid);
  const count = Math.min(10, ((retries[id] || {}).count || 0) + 1);
  const status = error && error.status || 0;
  const base = status === 400 || status === 401 ? 360 : status === 429 ? 30 : status === 403 ? 20 : 5;
  const delay = Math.min(1440, base * Math.pow(2, count - 1));
  retries[id] = { count, at: Date.now(), nextAt: Date.now() + delay * 60000, status };
  const keep = Object.keys(retries).sort((a, b) => retries[b].at - retries[a].at).slice(0, 1200);
  const bounded = {}; keep.forEach(k => { bounded[k] = retries[k]; });
  writeJSON(ctx, K.retry, bounded);
}
function clearRetry(ctx, uid) {
  const retries = readRetries(ctx);
  if (retries[String(uid)]) { delete retries[String(uid)]; writeJSON(ctx, K.retry, retries); }
}
function prepareBag(bag, history, bad, retries) {
  const active = [], waiting = [], seen = new Set();
  (Array.isArray(bag.items) ? bag.items : []).concat(Array.isArray(bag.waiting) ? bag.waiting : []).forEach(it => {
    if (!it || !it.uid) return;
    const id = String(it.uid);
    if (seen.has(id) || history.has(id) || bad.has(id)) return;
    seen.add(id);
    if (retries[id] && retries[id].nextAt > Date.now()) waiting.push(it);
    else active.push(it);
  });
  bag.items = active.slice(0, 100);
  bag.waiting = waiting.slice(0, 100); // 休眠项不挡预补货，亦不无限增长。
}

function cacheRatingAllowed(entry, cfg) {
  return !!(entry && entry.dataUri && cfg.ratingAllowed.includes(entry.rating));
}

/* ============================ 渲染 ============================ */

// DEBUG 诊断快照：袋余量 / 连续落空次数 / 退避剩余分钟 / 最近一次补袋 / 本轮耗时
function dbgSnapshot(bag, cfg) {
  return {
    bag: bag && Array.isArray(bag.items) ? bag.items.length : 0,
    misses: Number(bag && bag.searchMisses) || 0,
    waitMin: Math.max(0, Math.ceil(((Number(bag && bag.nextSearchAt) || 0) - Date.now()) / 60000)),
    refill: (bag && bag.lastRefill) || null,
    ms: cfg && cfg.startedAt ? Date.now() - cfg.startedAt : 0
  };
}

function buildWidget(entry, family, cfg, refreshAfter) {
  const children = [];
  const lines = [];

  if (cfg.showInfo && entry.dim) {
    // 放宽角标只放在调试行（开着 DEBUG 才显示），封面保持干净
    lines.push({
      type: 'text',
      text: entry.dim + (entry.score ? ' · ' + entry.score + ' 分' : ''),
      font: { size: 'caption1', weight: 'semibold' },
      textColor: '#FFFFFF',
      shadowColor: 'rgba(0,0,0,0.55)',
      shadowRadius: 3,
      shadowOffset: { x: 0, y: 1 },
      maxLines: 1,
      minScale: 0.7
    });
  }

  if (cfg.debug) {
    // 第一行：版本/站点/比例/画幅/分级/体积/排序（中号组件一行就这些，再多会被截断）
    lines.push({
      type: 'text',
      text: `${SCRIPT_VER} ${entry.site} ${entry.ar || '-'} ${cfg.ratioLabel} ${entry.rating || '-'}`
        + `${entry.sizeKb ? ' ' + entry.sizeKb + 'KB' : ''}`
        + ` ${cfg.sortLabel}${cfg.dateFilter ? '/' + cfg.periodLabel : ''}`,
      font: { size: 'caption2' },
      textColor: 'rgba(255,255,255,0.55)',
      maxLines: 1
    });
    // 第二行：诊断（回放/搜索次数/袋余量/落空次数/退避剩余/上次补袋/放宽标记/标签）
    // 放第二行才不会被第一行挤到屏幕外看不到
    // 缓存命中 / PIN 显示的是上一轮存的图，dbg 也是上一轮的 → 标「缓存(上次)」。
    // 但「本轮搜完没图、回退到缓存」时，本轮自己的搜索数/袋/退避/补袋才是诊断要看的 → 用 liveDbg 显示
    const fmtDbg = d => d ? ` 袋${d.bag} 错${d.misses} 退${d.waitMin}m`
      + (d.refill ? ` 补${d.refill.a}/${d.refill.r}${d.refill.s ? '!' + d.refill.s : ''}`
        + (d.refill.k !== undefined ? ` 看${d.refill.k}筛${d.refill.f}` : '') : '')
      + (d.ms ? ` ${(d.ms / 1000).toFixed(1)}s` : '') : '';
    let dbg2;
    if (cfg.liveDbg) dbg2 = `${entry.searches}搜` + fmtDbg(cfg.liveDbg) + ' 回退';
    else if (cfg.cachedView) dbg2 = `缓存(上次) ${entry.searches}搜`;
    else dbg2 = `${entry.recycled ? '回放 ' : ''}${entry.searches}搜` + fmtDbg(entry.dbg);
    dbg2 += (entry.cacheFailed ? ' 缓存写入失败' : '')
      + (entry.writeFailed ? ' 写失败' : '')
      + `${entry.tagFallback ? ' ⚠标签' : ''}${entry.periodRelaxed ? ' ⚠时段' : ''}${entry.ratioRelaxed ? ' ⚠画幅' : ''}`
      + `${entry.queryTags ? ' 「' + entry.queryTags + '」' : ''}`;
    lines.push({
      type: 'text',
      text: dbg2,
      font: { size: 'caption2' },
      textColor: 'rgba(255,255,255,0.55)',
      maxLines: 2,
      minScale: 0.75
    });
  }

  if (lines.length) {
    children.push({ type: 'spacer' });
    children.push({
      type: 'stack',
      direction: 'row',
      alignItems: 'end',
      gap: 0,
      padding: [30, 12, 10, 12],
      backgroundGradient: {
        type: 'linear',
        colors: ['rgba(0,0,0,0)', 'rgba(0,0,0,0.08)', 'rgba(0,0,0,0.42)', 'rgba(0,0,0,0.86)'],
        stops: [0, 0.3, 0.62, 1],
        startPoint: { x: 0.5, y: 0 },
        endPoint: { x: 0.5, y: 1 }
      },
      children: [
        { type: 'stack', direction: 'column', alignItems: 'start', gap: 2, children: lines },
        { type: 'spacer' }
      ]
    });
  }

  const node = {
    type: 'widget',
    refreshAfter,
    padding: 0,
    backgroundImage: entry.dataUri,
    children
  };
  if (entry.page) node.url = entry.page;
  return node;
}

function buildAccessory(ctx, family, cfg) {
  // 只加了锁屏组件时，小/中号桌面组件可能是空的 → 四个尺寸的缓存挨个找一遍
  const cached = Object.keys(RATIO_BY_FAMILY)
    .map(f => readJSON(ctx, K.cache + f))
    .filter(c => cacheRatingAllowed(c, cfg))
    .sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))[0] || null;
  const has = cached && cached.dataUri;

  const accRefresh = nextIso(15);   // 锁屏组件自己也要给刷新时间，否则某些场景会一直停在旧图
  if (family === 'accessoryCircular') {
    if (has) {
      return {
        type: 'widget', padding: 0, refreshAfter: accRefresh,
        ...(cached.page ? { url: cached.page } : {}),
        children: [{ type: 'image', src: cached.dataUri, resizeMode: 'cover', width: 60, height: 60, borderRadius: 'auto' }]
      };
    }
    return { type: 'widget', refreshAfter: accRefresh, children: [{ type: 'image', src: 'sf-symbol:photo.artframe', width: 28, height: 28 }] };
  }

  return {
    type: 'widget', padding: 0, refreshAfter: accRefresh,
    ...(cached && cached.page ? { url: cached.page } : {}),
    children: [{
      type: 'stack', direction: 'column', alignItems: 'start', gap: 1,
      children: [
        { type: 'text', text: (cached && cached.dim) || 'Konachan', font: { size: 'caption1', weight: 'semibold' }, maxLines: 1, minScale: 0.7 },
        { type: 'text', text: (cached && cached.site) || '等待刷新', font: { size: 'caption2' }, opacity: 0.7, maxLines: 1 }
      ]
    }]
  };
}

function buildError(message, cfg, refreshAfter) {
  return {
    type: 'widget',
    refreshAfter,
    backgroundColor: '#1C1C1E',
    padding: 16,
    gap: 8,
    url: 'https://konachan.com/',
    children: [
      { type: 'image', src: 'sf-symbol:exclamationmark.triangle.fill', color: '#FF9F0A', width: 24, height: 24 },
      { type: 'text', text: '加载失败', font: { size: 'headline', weight: 'bold' }, textColor: '#FFFFFF' },
      { type: 'text', text: message, font: { size: 'caption1' }, textColor: 'rgba(255,255,255,0.6)', maxLines: 3 },
      { type: 'spacer' },
      { type: 'text', text: '轻点打开 Konachan', font: { size: 'caption2' }, textColor: 'rgba(255,255,255,0.35)', maxLines: 1 }
    ]
  };
}

/* ============================ 工具 ============================ */

function readJSON(ctx, key) {
  try {
    const raw = ctx.storage.get(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function writeJSON(ctx, key, value) {
  try {
    ctx.storage.set(key, JSON.stringify(value));
    return true;
  } catch (e) {
    return false;      // 比如单张图 base64 太大写不进去，要能看出来
  }
}

// 下不下来的图（重定向到 HTML、404 之类）：记 7 天，别每次刷新都拿它试 3 遍
function readBad(ctx) {
  const o = readJSON(ctx, K.bad) || {};
  const now = Date.now();
  const out = {};
  Object.keys(o).forEach(k => { if (now - (Number(o[k]) || 0) < 7 * 86400000) out[k] = o[k]; });
  return out;
}

function markBad(ctx, id) {
  const o = readBad(ctx);
  o[String(id)] = Date.now();
  writeJSON(ctx, K.bad, o);
}


