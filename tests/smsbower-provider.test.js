const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const modulePath = path.resolve(__dirname, '../phone-sms/providers/smsbower.js');

function loadModule() {
  delete require.cache[require.resolve(modulePath)];
  delete global.PhoneSmsSmsBowerProvider;
  require(modulePath);
  return global.PhoneSmsSmsBowerProvider;
}

function response(payload, options = {}) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return {
    ok: options.ok !== false,
    status: options.status || 200,
    statusText: options.statusText || 'OK',
    async text() {
      return body;
    },
  };
}

test('SMSBower normalizes country order and parses country payloads', () => {
  const api = loadModule();
  assert.deepEqual(api.normalizeCountryOrder([52, '10', 52, { id: 6 }, 16]), [52, 10, 6]);
  assert.deepEqual(api.normalizeCountryOrder(undefined), [52]);
  assert.equal(api.normalizeCountryLabel('', 73), 'Brazil');
  assert.equal(api.normalizeCountryLabel('', 78), 'France');
  assert.equal(api.normalizeCountryLabel('', 151), 'Chile');
  assert.equal(api.normalizeCountryLabel('', 1001), 'Japan');
  assert.deepEqual(
    api.normalizeCountryLabels({ 73: 'Brazil', 78: 'France', 151: 'Chile', 1001: 'Japan' }, [1001, 73, 78, 151]),
    { 73: 'Brazil', 78: 'France', 1001: 'Japan' }
  );
  assert.deepEqual(api.parseCountriesPayload({
    52: { id: '52', eng: 'Thailand', chn: '泰国' },
    10: { id: '10', eng: 'Vietnam', chn: '越南' },
  }), [
    { id: 52, label: 'Thailand', englishLabel: 'Thailand', chineseLabel: '泰国' },
    { id: 10, label: 'Vietnam', englishLabel: 'Vietnam', chineseLabel: '越南' },
  ]);
});

test('SMSBower uses saved live labels and normalizes Brazil activations correctly', async () => {
  const api = loadModule();
  const provider = api.createProvider({
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      if (parsed.searchParams.get('action') === 'getPricesV2') {
        return response({ 73: { dr: { '0.05': 2 } } });
      }
      return response({
        activationId: 'brazil-order',
        phoneNumber: '5591980694326',
        countryCode: 73,
      });
    },
  });
  const state = {
    smsBowerApiKey: 'key',
    smsBowerCountryOrder: [73],
    smsBowerCountryLabels: { 73: 'Brazil' },
  };

  assert.deepEqual(provider.resolveCountryCandidates(state), [{ id: 73, label: 'Brazil' }]);
  assert.equal(provider.resolveCountryLabel(state, 73), 'Brazil');

  const activation = await provider.requestActivation(state);
  assert.equal(activation.countryId, 73);
  assert.equal(activation.countryLabel, 'Brazil');
  assert.equal(activation.phoneNumber, '5591980694326');
});

test('SMSBower fetches balance and price tiers with the independent API key', async () => {
  const api = loadModule();
  const requests = [];
  const provider = api.createProvider({
    fetchImpl: async (url) => {
      requests.push(new URL(url));
      const action = requests.at(-1).searchParams.get('action');
      if (action === 'getBalance') {
        return response('ACCESS_BALANCE:12.34');
      }
      return response({ 52: { dr: { '0.054': 2, '0.062': 5, '0.1': 0 } } });
    },
  });
  const state = { smsBowerApiKey: 'smsbower-key' };
  assert.deepEqual(await provider.fetchBalance(state), { balance: 12.34, raw: 'ACCESS_BALANCE:12.34' });
  const prices = await provider.fetchPrices(state, { id: 52 });
  assert.equal(prices.version, 2);
  assert.deepEqual(prices.tiers, [
    { price: 0.054, count: 2 },
    { price: 0.062, count: 5 },
  ]);
  assert.equal(requests[0].searchParams.get('api_key'), 'smsbower-key');
  assert.equal(requests[1].searchParams.get('service'), 'dr');
  assert.equal(requests[1].searchParams.get('country'), '52');
});

test('SMSBower falls back to getPrices when getPricesV2 has no usable tiers', async () => {
  const api = loadModule();
  const actions = [];
  const provider = api.createProvider({
    fetchImpl: async (url) => {
      const action = new URL(url).searchParams.get('action');
      actions.push(action);
      if (action === 'getPricesV2') {
        return response({ 52: { dr: {} } });
      }
      return response({ 52: { dr: { cost: 0.07, count: 3 } } });
    },
  });
  const result = await provider.fetchPrices({ smsBowerApiKey: 'key' }, { id: 52 });
  assert.deepEqual(actions, ['getPricesV2', 'getPrices']);
  assert.equal(result.version, 1);
  assert.deepEqual(result.tiers, [{ price: 0.07, count: 3 }]);
});

test('SMSBower acquires with service, country and configured price range', async () => {
  const api = loadModule();
  const requests = [];
  const provider = api.createProvider({
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      requests.push(parsed);
      if (parsed.searchParams.get('action') === 'getPricesV2') {
        return response({ 52: { dr: { '0.054': 1, '0.062': 9 } } });
      }
      return response({
        activationId: 'order-1',
        phoneNumber: '66123456789',
        activationCost: 0.054,
        countryCode: 52,
        canGetAnotherSms: true,
      });
    },
  });
  const activation = await provider.requestActivation({
    smsBowerApiKey: 'key',
    smsBowerCountryOrder: [52],
    smsBowerMinPrice: '0.05',
    smsBowerMaxPrice: '0.06',
  });
  assert.equal(activation.provider, 'smsbower');
  assert.equal(activation.activationId, 'order-1');
  assert.equal(activation.phoneNumber, '66123456789');
  assert.equal(activation.price, 0.054);
  const buyRequest = requests.find((entry) => entry.searchParams.get('action') === 'getNumberV2');
  assert.equal(buyRequest.searchParams.get('service'), 'dr');
  assert.equal(buyRequest.searchParams.get('country'), '52');
  assert.equal(buyRequest.searchParams.get('minPrice'), '0.05');
  assert.equal(buyRequest.searchParams.get('maxPrice'), '0.06');
});

test('SMSBower orders countries by the selected price strategy', async () => {
  const api = loadModule();
  const boughtCountries = [];
  const provider = api.createProvider({
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      const action = parsed.searchParams.get('action');
      const country = parsed.searchParams.get('country');
      if (action === 'getPricesV2') {
        const price = country === '52' ? '0.08' : '0.05';
        return response({ [country]: { dr: { [price]: 2 } } });
      }
      boughtCountries.push(country);
      return response({ activationId: 'order-2', phoneNumber: '84123456789', countryCode: Number(country) });
    },
  });
  await provider.requestActivation({
    smsBowerApiKey: 'key',
    smsBowerCountryOrder: [52, 10],
    smsBowerAcquirePriority: 'price',
  });
  assert.deepEqual(boughtCountries, ['10']);
});

test('SMSBower polls status and returns a new verification code', async () => {
  const api = loadModule();
  const statuses = ['STATUS_WAIT_CODE', 'STATUS_WAIT_RETRY:123456', 'STATUS_OK:654321'];
  const provider = api.createProvider({
    fetchImpl: async () => response(statuses.shift()),
    sleepWithStop: async () => {},
  });
  const code = await provider.pollActivationCode(
    { smsBowerApiKey: 'key' },
    { activationId: 'order-3', phoneNumber: '66111111111', countryId: 52 },
    { timeoutMs: 10000, intervalMs: 1000, maxRounds: 3, ignoredPhoneCodeKeys: ['123456'] }
  );
  assert.equal(code, '654321');
});

test('SMSBower lifecycle uses statuses 3, 6 and 8', async () => {
  const api = loadModule();
  const statuses = [];
  const provider = api.createProvider({
    fetchImpl: async (url) => {
      statuses.push(new URL(url).searchParams.get('status'));
      return response('ACCESS_READY');
    },
  });
  const state = { smsBowerApiKey: 'key' };
  const activation = { activationId: 'order-4', phoneNumber: '66111111111', countryId: 52 };
  await provider.requestAdditionalSms(state, activation);
  await provider.finishActivation(state, activation);
  await provider.cancelActivation(state, activation);
  await provider.banActivation(state, activation);
  assert.deepEqual(statuses, ['3', '6', '8', '8']);
});

test('SMSBower rotate tolerates early cancellation denial and never persists reuse', async () => {
  const api = loadModule();
  const logs = [];
  const provider = api.createProvider({
    addLog: async (message, level) => logs.push({ message, level }),
    fetchImpl: async () => response('EARLY_CANCEL_DENIED'),
  });
  const result = await provider.rotateActivation(
    { smsBowerApiKey: 'key' },
    { activationId: 'order-5', phoneNumber: '66111111111', countryId: 52 },
    { releaseAction: 'cancel' }
  );
  assert.equal(result.deferredRelease, true);
  assert.equal(result.nextActivation, null);
  assert.equal(provider.canPersistReusableActivation(), false);
  assert.equal(provider.capabilities.supportsReusableActivation, false);
  assert.equal(logs[0].level, 'warn');
});

test('SMSBower reports invalid keys, no numbers and poll timeouts', async () => {
  const api = loadModule();
  const badKeyProvider = api.createProvider({ fetchImpl: async () => response('BAD_KEY') });
  await assert.rejects(
    () => badKeyProvider.fetchBalance({ smsBowerApiKey: 'bad' }),
    /API Key 无效/
  );

  const noNumbersProvider = api.createProvider({
    fetchImpl: async (url) => {
      const action = new URL(url).searchParams.get('action');
      if (action === 'getPricesV2') {
        return response({ 52: { dr: { '0.05': 1 } } });
      }
      return response('NO_NUMBERS');
    },
  });
  await assert.rejects(
    () => noNumbersProvider.requestActivation({ smsBowerApiKey: 'key', smsBowerCountryOrder: [52] }),
    /NO_NUMBERS/
  );

  const timeoutProvider = api.createProvider({
    fetchImpl: async () => response('STATUS_WAIT_CODE'),
    sleepWithStop: async () => {},
  });
  await assert.rejects(
    () => timeoutProvider.pollActivationCode(
      { smsBowerApiKey: 'key' },
      { activationId: 'order-6', phoneNumber: '66111111111', countryId: 52 },
      { timeoutMs: 5000, intervalMs: 1000, maxRounds: 2 }
    ),
    /PHONE_CODE_TIMEOUT::/
  );
});
