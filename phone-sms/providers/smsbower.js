// phone-sms/providers/smsbower.js - SMSBower phone verification provider
(function attachSmsBowerProvider(root, factory) {
  root.PhoneSmsSmsBowerProvider = factory();
})(typeof self !== 'undefined' ? self : globalThis, function createSmsBowerProviderModule() {
  const PROVIDER_ID = 'smsbower';
  const DEFAULT_BASE_URL = 'https://smsbower.page/stubs/handler_api.php';
  const DEFAULT_SERVICE_CODE = 'dr';
  const DEFAULT_SERVICE_LABEL = 'OpenAI (ChatGPT)';
  const DEFAULT_COUNTRY_ID = 52;
  const DEFAULT_COUNTRY_LABEL = 'Thailand';
  const DEFAULT_REQUEST_TIMEOUT_MS = 20000;
  const DEFAULT_POLL_TIMEOUT_MS = 180000;
  const DEFAULT_POLL_INTERVAL_MS = 5000;
  const PHONE_CODE_TIMEOUT_ERROR_PREFIX = 'PHONE_CODE_TIMEOUT::';
  const ACQUIRE_PRIORITY_COUNTRY = 'country';
  const ACQUIRE_PRIORITY_PRICE = 'price';
  const ACQUIRE_PRIORITY_PRICE_HIGH = 'price_high';
  const COUNTRY_LABELS = Object.freeze({
    6: 'Indonesia',
    10: 'Vietnam',
    16: 'United Kingdom',
    43: 'Germany',
    52: 'Thailand',
    73: 'Brazil',
    78: 'France',
    151: 'Chile',
    187: 'USA (virtual)',
    1001: 'Japan',
  });

  function normalizeText(value = '', fallback = '') {
    return String(value ?? '').trim() || fallback;
  }

  function normalizeCountryId(value, fallback = DEFAULT_COUNTRY_ID) {
    const numeric = Math.floor(Number(value));
    if (Number.isFinite(numeric) && numeric >= 0) {
      return numeric;
    }
    const fallbackNumeric = Math.floor(Number(fallback));
    return Number.isFinite(fallbackNumeric) && fallbackNumeric >= 0
      ? fallbackNumeric
      : DEFAULT_COUNTRY_ID;
  }

  function normalizeCountryKey(value) {
    const id = normalizeCountryId(value, -1);
    return id >= 0 ? String(id) : '';
  }

  function normalizeCountryLabel(value = '', countryId = DEFAULT_COUNTRY_ID) {
    const label = normalizeText(value);
    if (label) {
      return label;
    }
    const id = normalizeCountryId(countryId);
    return COUNTRY_LABELS[id] || `Country #${id}`;
  }

  function normalizeCountryOrder(value, fallback = [DEFAULT_COUNTRY_ID]) {
    const source = Array.isArray(value) ? value : String(value || '').split(/[\r\n,，;；]+/);
    const normalized = [];
    const seen = new Set();
    source.forEach((entry) => {
      const rawId = entry && typeof entry === 'object' && !Array.isArray(entry)
        ? (entry.id ?? entry.countryId ?? entry.value)
        : entry;
      if (rawId === undefined || rawId === null || String(rawId).trim() === '') {
        return;
      }
      const id = normalizeCountryId(rawId, -1);
      if (id < 0 || seen.has(id)) {
        return;
      }
      seen.add(id);
      normalized.push(id);
    });
    if (normalized.length) {
      return normalized.slice(0, 3);
    }
    if (value !== undefined && value !== null && (Array.isArray(value) || String(value).trim())) {
      return [];
    }
    return normalizeCountryOrder(fallback, []).slice(0, 3);
  }

  function normalizeCountryLabels(value = {}, countryOrder = null) {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const normalizedOrder = countryOrder === null
      ? []
      : normalizeCountryOrder(countryOrder, []);
    const candidateIds = normalizedOrder.length
      ? normalizedOrder
      : Object.keys(source).map((key) => normalizeCountryId(key, -1)).filter((id) => id >= 0).slice(0, 3);
    const normalized = {};
    candidateIds.forEach((id) => {
      const label = normalizeText(source[id] ?? source[String(id)]);
      if (label) {
        normalized[String(id)] = label;
      }
    });
    return normalized;
  }

  function normalizeAcquirePriority(value = '') {
    const normalized = normalizeText(value).toLowerCase();
    if (normalized === ACQUIRE_PRIORITY_PRICE) {
      return ACQUIRE_PRIORITY_PRICE;
    }
    if (normalized === ACQUIRE_PRIORITY_PRICE_HIGH) {
      return ACQUIRE_PRIORITY_PRICE_HIGH;
    }
    return ACQUIRE_PRIORITY_COUNTRY;
  }

  function normalizePrice(value) {
    if (value === undefined || value === null || String(value).trim() === '') {
      return null;
    }
    const numeric = Number(String(value).trim().replace(',', '.'));
    if (!Number.isFinite(numeric) || numeric <= 0) {
      return null;
    }
    return Math.round(numeric * 10000) / 10000;
  }

  function resolvePriceRange(state = {}) {
    const minPriceLimit = normalizePrice(state?.smsBowerMinPrice);
    const maxPriceLimit = normalizePrice(state?.smsBowerMaxPrice);
    return {
      minPriceLimit,
      maxPriceLimit,
      hasMinPriceLimit: minPriceLimit !== null,
      hasMaxPriceLimit: maxPriceLimit !== null,
      invalidRange: minPriceLimit !== null && maxPriceLimit !== null && minPriceLimit > maxPriceLimit,
    };
  }

  function formatPriceRangeText(minPriceLimit = null, maxPriceLimit = null) {
    const minPrice = normalizePrice(minPriceLimit);
    const maxPrice = normalizePrice(maxPriceLimit);
    if (minPrice !== null && maxPrice !== null) {
      return `${minPrice}~${maxPrice}`;
    }
    if (minPrice !== null) {
      return `${minPrice}~`;
    }
    if (maxPrice !== null) {
      return `~${maxPrice}`;
    }
    return 'unbounded';
  }

  function describePayload(payload) {
    if (payload && typeof payload === 'object') {
      if (payload.title || payload.error || payload.message || payload.detail) {
        return normalizeText(payload.title || payload.error || payload.message || payload.detail);
      }
      try {
        return JSON.stringify(payload);
      } catch {
        return String(payload);
      }
    }
    return normalizeText(payload);
  }

  function parseResponseText(rawText = '') {
    const text = String(rawText || '').trim();
    if (!text) {
      return '';
    }
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  function resolveConfig(state = {}, deps = {}) {
    return {
      apiKey: normalizeText(state?.smsBowerApiKey),
      baseUrl: DEFAULT_BASE_URL,
      fetchImpl: deps.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null),
      requestTimeoutMs: deps.requestTimeoutMs || DEFAULT_REQUEST_TIMEOUT_MS,
    };
  }

  function createActionError(action = '', payload = '') {
    const reason = describePayload(payload) || 'empty response';
    let localized = reason;
    if (/\bBAD_KEY\b/i.test(reason)) {
      localized = 'API Key 无效（BAD_KEY）';
    } else if (/\bNO_BALANCE\b|\bNOT_ENOUGH_BALANCE\b/i.test(reason)) {
      localized = '余额不足';
    } else if (/\bNO_NUMBERS\b/i.test(reason)) {
      localized = '暂无可用号码（NO_NUMBERS）';
    } else if (/\bNO_ACTIVATION\b/i.test(reason)) {
      localized = '订单不存在或已失效（NO_ACTIVATION）';
    }
    const error = new Error(`SMSBower ${action} failed: ${localized}`);
    error.payload = payload;
    error.smsBowerReason = reason;
    return error;
  }

  function isApiError(payload) {
    const text = describePayload(payload);
    return /^(BAD_KEY|BAD_ACTION|BAD_SERVICE|BAD_COUNTRY|BAD_STATUS|NO_ACTIVATION|NO_BALANCE|NOT_ENOUGH_BALANCE|NO_NUMBERS|EARLY_CANCEL_DENIED)(?::|$)/i.test(text);
  }

  function isNoNumbersPayload(payload) {
    return /\bNO_NUMBERS\b/i.test(describePayload(payload));
  }

  function isEarlyCancelDenied(errorOrPayload) {
    return /\bEARLY_CANCEL_DENIED\b/i.test(
      errorOrPayload?.smsBowerReason || errorOrPayload?.message || describePayload(errorOrPayload)
    );
  }

  async function fetchPayload(config, query = {}, actionLabel = '') {
    if (!config.apiKey) {
      throw new Error('SMSBower API Key 缺失，请先在侧边栏填写 API Key。');
    }
    if (!config.fetchImpl) {
      throw new Error('SMSBower 网络请求实现不可用。');
    }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timeoutId = controller
      ? setTimeout(() => controller.abort(), Number(config.requestTimeoutMs) || DEFAULT_REQUEST_TIMEOUT_MS)
      : null;
    try {
      const url = new URL(config.baseUrl);
      url.searchParams.set('api_key', config.apiKey);
      Object.entries(query || {}).forEach(([key, value]) => {
        if (value !== undefined && value !== null && String(value).trim() !== '') {
          url.searchParams.set(key, String(value));
        }
      });
      const response = await config.fetchImpl(url.toString(), {
        method: 'GET',
        cache: 'no-store',
        signal: controller?.signal,
      });
      const payload = parseResponseText(await response.text());
      if (!response.ok || isApiError(payload)) {
        const error = createActionError(actionLabel || query.action, payload || response.statusText || response.status);
        error.status = response.status;
        throw error;
      }
      return payload;
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw new Error(`SMSBower ${actionLabel || query.action || 'request'} 请求超时。`);
      }
      throw error;
    } finally {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
    }
  }

  function parseCountriesPayload(payload = {}) {
    const source = Array.isArray(payload)
      ? payload
      : (payload && typeof payload === 'object' ? Object.values(payload) : []);
    const seen = new Set();
    return source
      .map((entry) => {
        const id = normalizeCountryId(entry?.id ?? entry?.countryId, -1);
        if (id < 0 || seen.has(id)) {
          return null;
        }
        seen.add(id);
        return {
          id,
          label: normalizeCountryLabel(entry?.eng || entry?.chn || entry?.rus, id),
          englishLabel: normalizeText(entry?.eng),
          chineseLabel: normalizeText(entry?.chn),
        };
      })
      .filter(Boolean)
      .sort((left, right) => left.label.localeCompare(right.label, 'en'));
  }

  async function fetchCountries(state = {}, deps = {}) {
    const payload = await fetchPayload(resolveConfig(state, deps), {
      action: 'getCountries',
    }, 'getCountries');
    return parseCountriesPayload(payload);
  }

  async function fetchBalance(state = {}, deps = {}) {
    const payload = await fetchPayload(resolveConfig(state, deps), {
      action: 'getBalance',
    }, 'getBalance');
    const match = describePayload(payload).match(/^ACCESS_BALANCE:([\d.]+)$/i);
    if (!match) {
      throw createActionError('getBalance', payload);
    }
    return { balance: Number(match[1]), raw: payload };
  }

  function getCountryServiceNode(payload = {}, countryId = DEFAULT_COUNTRY_ID) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return null;
    }
    const countryNode = payload[String(normalizeCountryId(countryId))];
    if (!countryNode || typeof countryNode !== 'object') {
      return null;
    }
    return countryNode[DEFAULT_SERVICE_CODE] || null;
  }

  function parsePriceTiers(payload = {}, countryId = DEFAULT_COUNTRY_ID) {
    const serviceNode = getCountryServiceNode(payload, countryId);
    if (!serviceNode || typeof serviceNode !== 'object') {
      return [];
    }
    const tiers = [];
    if (Object.prototype.hasOwnProperty.call(serviceNode, 'cost')) {
      const price = normalizePrice(serviceNode.cost);
      const count = Math.max(0, Math.floor(Number(serviceNode.count) || 0));
      if (price !== null && count > 0) {
        tiers.push({ price, count });
      }
    } else {
      Object.entries(serviceNode).forEach(([rawPrice, rawCount]) => {
        const price = normalizePrice(rawPrice);
        const count = Math.max(0, Math.floor(Number(rawCount) || 0));
        if (price !== null && count > 0) {
          tiers.push({ price, count });
        }
      });
    }
    const merged = new Map();
    tiers.forEach(({ price, count }) => {
      merged.set(price, (merged.get(price) || 0) + count);
    });
    return Array.from(merged.entries())
      .map(([price, count]) => ({ price, count }))
      .sort((left, right) => left.price - right.price);
  }

  async function fetchPrices(state = {}, countryConfig = {}, deps = {}) {
    const countryId = normalizeCountryId(countryConfig?.id ?? countryConfig?.countryId);
    const config = resolveConfig(state, deps);
    try {
      const payload = await fetchPayload(config, {
        action: 'getPricesV2',
        service: DEFAULT_SERVICE_CODE,
        country: countryId,
      }, 'getPricesV2');
      const tiers = parsePriceTiers(payload, countryId);
      if (tiers.length) {
        return { payload, tiers, version: 2 };
      }
    } catch (error) {
      if (/BAD_KEY|NO_BALANCE|NOT_ENOUGH_BALANCE/i.test(error?.message || '')) {
        throw error;
      }
    }
    const payload = await fetchPayload(config, {
      action: 'getPrices',
      service: DEFAULT_SERVICE_CODE,
      country: countryId,
    }, 'getPrices');
    return { payload, tiers: parsePriceTiers(payload, countryId), version: 1 };
  }

  function resolveCountryCandidates(state = {}) {
    const order = normalizeCountryOrder(state?.smsBowerCountryOrder);
    const labels = normalizeCountryLabels(state?.smsBowerCountryLabels, order);
    return order.map((id) => ({
      id,
      label: normalizeCountryLabel(labels[String(id)], id),
    }));
  }

  function resolveCountryLabel(state = {}, countryId = DEFAULT_COUNTRY_ID) {
    const id = normalizeCountryId(countryId);
    const labels = normalizeCountryLabels(state?.smsBowerCountryLabels, [id]);
    return normalizeCountryLabel(labels[String(id)], id);
  }

  function normalizeActivation(record = {}, fallback = {}) {
    const source = record && typeof record === 'object' ? record : {};
    const activationId = normalizeText(
      source.activationId ?? source.activation_id ?? source.id ?? fallback.activationId
    );
    const phoneNumber = normalizeText(
      source.phoneNumber ?? source.phone_number ?? source.phone ?? fallback.phoneNumber
    );
    if (!activationId || !phoneNumber) {
      return null;
    }
    const countryId = normalizeCountryId(
      source.countryId ?? source.countryCode ?? source.country ?? fallback.countryId
    );
    const price = normalizePrice(
      source.price ?? source.activationCost ?? source.cost ?? fallback.price
    );
    return {
      activationId,
      phoneNumber,
      provider: PROVIDER_ID,
      serviceCode: DEFAULT_SERVICE_CODE,
      countryId,
      countryLabel: normalizeCountryLabel(source.countryLabel || fallback.countryLabel, countryId),
      successfulUses: Math.max(0, Math.floor(Number(source.successfulUses ?? fallback.successfulUses) || 0)),
      maxUses: 1,
      ...(price !== null ? { price } : {}),
      ...(source.canGetAnotherSms !== undefined
        ? { canGetAnotherSms: Boolean(source.canGetAnotherSms) }
        : {}),
      activationTime: normalizeText(source.activationTime || fallback.activationTime),
    };
  }

  function normalizeActivationPayload(payload, fallback = {}) {
    const direct = normalizeActivation(payload, fallback);
    if (direct) {
      return direct;
    }
    const match = describePayload(payload).match(/^ACCESS_NUMBER:([^:]+):(.+)$/i);
    if (!match) {
      return null;
    }
    return normalizeActivation({
      activationId: match[1],
      phoneNumber: match[2],
    }, fallback);
  }

  function resolveActivationCountry(activation = {}, state = {}) {
    const normalized = normalizeActivation(activation) || activation || {};
    const id = normalizeCountryId(normalized.countryId, resolveCountryCandidates(state)[0]?.id);
    const explicitLabel = normalizeText(activation?.countryLabel);
    return {
      id,
      label: normalizeCountryLabel(explicitLabel || resolveCountryLabel(state, id), id),
    };
  }

  function getActivationCountryKey(activation = {}) {
    return normalizeCountryKey(activation?.countryId ?? activation?.countryCode ?? activation?.country);
  }

  function getActivationPrice(activation = {}) {
    return normalizePrice(activation?.price ?? activation?.activationCost ?? activation?.cost);
  }

  function filterPriceTiers(tiers = [], range = {}, floorPrice = null) {
    const floor = normalizePrice(floorPrice);
    return (Array.isArray(tiers) ? tiers : []).filter((entry) => {
      const price = normalizePrice(entry?.price);
      return price !== null
        && (!range.hasMinPriceLimit || price >= range.minPriceLimit)
        && (!range.hasMaxPriceLimit || price <= range.maxPriceLimit)
        && (floor === null || price > floor)
        && Number(entry?.count) > 0;
    });
  }

  async function buildCountryAttempts(state = {}, options = {}, deps = {}) {
    const range = resolvePriceRange(state);
    if (range.invalidRange) {
      throw new Error(`SMSBower 价格区间无效：最低购买价 ${range.minPriceLimit} 高于价格上限 ${range.maxPriceLimit}。`);
    }
    const blocked = new Set(
      (Array.isArray(options?.blockedCountryIds) ? options.blockedCountryIds : [])
        .map(normalizeCountryKey)
        .filter(Boolean)
    );
    const floorMap = options?.countryPriceFloorByCountryId && typeof options.countryPriceFloorByCountryId === 'object'
      ? options.countryPriceFloorByCountryId
      : {};
    const allCandidates = resolveCountryCandidates(state);
    let candidates = allCandidates.filter((entry) => !blocked.has(normalizeCountryKey(entry.id)));
    if (!candidates.length) {
      candidates = allCandidates;
    }
    const attempts = [];
    for (let index = 0; index < candidates.length; index += 1) {
      const country = candidates[index];
      let tiers = [];
      try {
        tiers = (await fetchPrices(state, country, deps)).tiers;
      } catch (error) {
        if (/BAD_KEY|NO_BALANCE|NOT_ENOUGH_BALANCE/i.test(error?.message || '')) {
          throw error;
        }
      }
      const floorPrice = floorMap[normalizeCountryKey(country.id)];
      const eligibleTiers = filterPriceTiers(tiers, range, floorPrice);
      attempts.push({
        country,
        index,
        tiers,
        eligibleTiers,
        lowestPrice: eligibleTiers[0]?.price ?? Number.POSITIVE_INFINITY,
        highestPrice: eligibleTiers[eligibleTiers.length - 1]?.price ?? Number.NEGATIVE_INFINITY,
        floorPrice: normalizePrice(floorPrice),
      });
    }
    const priority = normalizeAcquirePriority(state?.smsBowerAcquirePriority);
    if (priority === ACQUIRE_PRIORITY_PRICE) {
      attempts.sort((left, right) => left.lowestPrice - right.lowestPrice || left.index - right.index);
    } else if (priority === ACQUIRE_PRIORITY_PRICE_HIGH) {
      attempts.sort((left, right) => right.highestPrice - left.highestPrice || left.index - right.index);
    }
    return { attempts, range, priority };
  }

  async function requestActivation(state = {}, options = {}, deps = {}) {
    const { attempts, range, priority } = await buildCountryAttempts(state, options, deps);
    if (!attempts.length) {
      throw new Error('步骤 9：SMSBower 未选择国家，请先在接码设置中至少选择 1 个国家。');
    }
    const config = resolveConfig(state, deps);
    const failures = [];
    for (const attempt of attempts) {
      if (attempt.tiers.length && !attempt.eligibleTiers.length) {
        failures.push(`${attempt.country.label}: 价格区间内暂无库存`);
        continue;
      }
      let requestMinPrice = range.minPriceLimit;
      let requestMaxPrice = range.maxPriceLimit;
      if (attempt.floorPrice !== null) {
        const nextTier = attempt.eligibleTiers[0]?.price;
        requestMinPrice = nextTier ?? Math.round((attempt.floorPrice + 0.0001) * 10000) / 10000;
      }
      if (priority === ACQUIRE_PRIORITY_PRICE_HIGH && attempt.eligibleTiers.length) {
        requestMinPrice = attempt.highestPrice;
        requestMaxPrice = attempt.highestPrice;
      }
      try {
        const payload = await fetchPayload(config, {
          action: 'getNumberV2',
          service: DEFAULT_SERVICE_CODE,
          country: attempt.country.id,
          minPrice: requestMinPrice,
          maxPrice: requestMaxPrice,
        }, 'getNumberV2');
        const activation = normalizeActivationPayload(payload, {
          countryId: attempt.country.id,
          countryLabel: attempt.country.label,
          price: attempt.eligibleTiers[0]?.price,
        });
        if (!activation) {
          throw createActionError('getNumberV2', payload);
        }
        return activation;
      } catch (error) {
        if (isNoNumbersPayload(error?.smsBowerReason || error?.message)) {
          failures.push(`${attempt.country.label}: NO_NUMBERS`);
          continue;
        }
        throw error;
      }
    }
    throw new Error(`SMSBower 暂无可用号码（NO_NUMBERS）。${failures.join('；')}`);
  }

  function extractVerificationCode(value = '') {
    const text = normalizeText(value);
    return text.match(/\b(\d{4,8})\b/)?.[1] || '';
  }

  async function getActivationStatus(state = {}, activation = {}, deps = {}) {
    const normalized = normalizeActivation(activation);
    if (!normalized) {
      throw new Error('SMSBower 订单信息无效。');
    }
    return fetchPayload(resolveConfig(state, deps), {
      action: 'getStatus',
      id: normalized.activationId,
    }, 'getStatus');
  }

  async function pollActivationCode(state = {}, activation = {}, options = {}, deps = {}) {
    const normalized = normalizeActivation(activation);
    if (!normalized) {
      throw new Error('SMSBower 订单信息无效。');
    }
    const timeoutMs = Math.max(1000, Number(options.timeoutMs) || DEFAULT_POLL_TIMEOUT_MS);
    const intervalMs = Math.max(1000, Number(options.intervalMs) || DEFAULT_POLL_INTERVAL_MS);
    const maxRounds = Math.max(1, Math.floor(Number(options.maxRounds) || Math.ceil(timeoutMs / intervalMs)));
    const ignoredCodes = new Set(
      (Array.isArray(options?.ignoredPhoneCodeKeys) ? options.ignoredPhoneCodeKeys : [])
        .map((value) => normalizeText(value))
        .filter(Boolean)
    );
    const startedAt = Date.now();
    let rounds = 0;
    let lastStatus = '';
    while (Date.now() - startedAt < timeoutMs && rounds < maxRounds) {
      deps.throwIfStopped?.();
      rounds += 1;
      const payload = await getActivationStatus(state, normalized, deps);
      const text = describePayload(payload);
      lastStatus = text;
      const okMatch = text.match(/^STATUS_OK:(.+)$/i);
      if (okMatch) {
        const code = extractVerificationCode(okMatch[1]);
        if (code && !ignoredCodes.has(code)) {
          return code;
        }
      } else if (/^STATUS_CANCEL$/i.test(text)) {
        throw new Error('SMSBower 订单在短信到达前已被取消。');
      } else if (!/^STATUS_(WAIT_CODE|WAIT_RETRY|WAIT_RESEND)(?::.*)?$/i.test(text)) {
        throw createActionError('getStatus', payload);
      }
      options?.onPendingStatus?.(text);
      if (Date.now() - startedAt < timeoutMs && rounds < maxRounds) {
        await deps.sleepWithStop?.(intervalMs);
      }
    }
    throw new Error(`${PHONE_CODE_TIMEOUT_ERROR_PREFIX}等待手机验证码超时。${lastStatus ? ` SMSBower 最后状态：${lastStatus}` : ''}`);
  }

  async function setActivationStatus(state = {}, activation = {}, status, deps = {}) {
    const normalized = normalizeActivation(activation);
    if (!normalized) {
      throw new Error('SMSBower 订单信息无效。');
    }
    return fetchPayload(resolveConfig(state, deps), {
      action: 'setStatus',
      id: normalized.activationId,
      status: Math.floor(Number(status) || 0),
    }, `setStatus(${status})`);
  }

  async function finishActivation(state = {}, activation = {}, deps = {}) {
    return setActivationStatus(state, activation, 6, deps);
  }

  async function cancelActivation(state = {}, activation = {}, deps = {}) {
    return setActivationStatus(state, activation, 8, deps);
  }

  async function banActivation(state = {}, activation = {}, deps = {}) {
    return setActivationStatus(state, activation, 8, deps);
  }

  async function requestAdditionalSms(state = {}, activation = {}, deps = {}) {
    return setActivationStatus(state, activation, 3, deps);
  }

  async function reuseActivation(state = {}, activation = {}, deps = {}) {
    await requestAdditionalSms(state, activation, deps);
    return normalizeActivation(activation);
  }

  async function rotateActivation(state = {}, activation = {}, options = {}, deps = {}) {
    try {
      if (normalizeText(options?.releaseAction).toLowerCase() === 'ban') {
        await banActivation(state, activation, deps);
      } else {
        await cancelActivation(state, activation, deps);
      }
    } catch (error) {
      if (!isEarlyCancelDenied(error)) {
        throw error;
      }
      await deps.addLog?.('SMSBower 当前订单尚未达到可取消时间，将继续换号；请稍后在平台检查该订单。', 'warn');
      return {
        currentTicketId: normalizeText(activation?.activationId),
        nextActivation: null,
        deferredRelease: true,
      };
    }
    return {
      currentTicketId: normalizeText(activation?.activationId),
      nextActivation: null,
    };
  }

  function createProvider(deps = {}) {
    const providerDeps = {
      addLog: deps.addLog,
      fetchImpl: deps.fetchImpl,
      requestTimeoutMs: deps.requestTimeoutMs || DEFAULT_REQUEST_TIMEOUT_MS,
      sleepWithStop: deps.sleepWithStop,
      throwIfStopped: deps.throwIfStopped,
    };
    const capabilities = Object.freeze({
      supportsReusableActivation: false,
      supportsAutomaticFreeReuse: false,
      supportsFreeReusePreservation: false,
      supportsPageResend: true,
      supportsPageResendProbe: true,
      requiresCountrySelection: true,
    });
    return {
      id: PROVIDER_ID,
      label: 'SMSBower',
      capabilities,
      defaultCountryId: DEFAULT_COUNTRY_ID,
      defaultCountryLabel: DEFAULT_COUNTRY_LABEL,
      defaultProduct: DEFAULT_SERVICE_CODE,
      normalizeCountryId,
      normalizeCountryLabel,
      normalizeCountryLabels,
      normalizeCountryOrder,
      normalizeCountryKey,
      normalizeAcquirePriority,
      normalizeActivation,
      resolveCountryCandidates,
      resolveCountryLabel,
      resolveActivationCountry,
      getActivationCountryKey,
      getActivationPrice,
      resolvePriceRange,
      formatPriceRangeText,
      requestActivation: (state, options) => requestActivation(state, options, providerDeps),
      reuseActivation: (state, activation) => reuseActivation(state, activation, providerDeps),
      finishActivation: (state, activation) => finishActivation(state, activation, providerDeps),
      cancelActivation: (state, activation) => cancelActivation(state, activation, providerDeps),
      banActivation: (state, activation) => banActivation(state, activation, providerDeps),
      requestAdditionalSms: (state, activation) => requestAdditionalSms(state, activation, providerDeps),
      getActivationStatus: (state, activation) => getActivationStatus(state, activation, providerDeps),
      rotateActivation: (state, activation, options) => rotateActivation(state, activation, options, providerDeps),
      pollActivationCode: (state, activation, options) => pollActivationCode(state, activation, options, providerDeps),
      prepareActivationForReuse: async () => ({
        ok: false,
        reason: 'prepare_unsupported',
        message: 'SMSBower 不支持跨账号自动复用订单。',
      }),
      canPersistReusableActivation: () => false,
      canPreserveActivationForFreeReuse: () => false,
      shouldUsePageResend: () => true,
      shouldProbePageResend: () => true,
      fetchCountries: (state) => fetchCountries(state, providerDeps),
      fetchBalance: (state) => fetchBalance(state, providerDeps),
      fetchPrices: (state, countryConfig) => fetchPrices(state, countryConfig, providerDeps),
      parseCountriesPayload,
      parsePriceTiers,
      extractVerificationCode,
      isNoNumbersPayload,
      isEarlyCancelDenied,
    };
  }

  return {
    PROVIDER_ID,
    DEFAULT_BASE_URL,
    DEFAULT_SERVICE_CODE,
    DEFAULT_COUNTRY_ID,
    DEFAULT_COUNTRY_LABEL,
    ACQUIRE_PRIORITY_COUNTRY,
    ACQUIRE_PRIORITY_PRICE,
    ACQUIRE_PRIORITY_PRICE_HIGH,
    normalizeCountryLabel,
    normalizeCountryOrder,
    normalizeCountryLabels,
    normalizeAcquirePriority,
    normalizePrice,
    parseCountriesPayload,
    parsePriceTiers,
    createProvider,
  };
});
