'use strict';

const test = require('tape');
const har = require('../openapi-to-har');
const snippets = require('../index');
const {randomBytes} = require('../crypto-browser');

test('browser crypto adapter returns secure byte buffers without a fallback', t => {
  const bytes = randomBytes(32);
  t.equal(Buffer.isBuffer(bytes), true);
  t.equal(bytes.length, 32);
  t.ok(bytes.some(byte => byte !== 0));
  t.end();
});

test('response samples support OAS 3 media types and Swagger 2 schemas', t => {
  const oas = {
    openapi: '3.0.3',
    paths: {'/pets': {get: {responses: {'200': {content: {
      'text/plain': {schema: {type: 'string', example: 'fallback'}},
      'application/json': {schema: {type: 'object', properties: {
        id: {type: 'integer', example: 7},
        label: {type: 'string', readOnly: true, example: 'visible'},
      }}},
    }}}}}},
  };
  t.deepEqual(snippets.getResponseSample(oas, '/pets', 'GET', '200'), {id: 7, label: 'visible'});

  const swagger = {swagger: '2.0', paths: {'/pets': {get: {responses: {
    200: {schema: {type: 'array', items: {type: 'string', example: 'pet'}}},
  }}}}};
  t.deepEqual(snippets.getResponseSample(swagger, '/pets', 'get', 200), ['pet']);
  t.end();
});

test('response sampling falls back safely for missing and invalid schemas', t => {
  const fallback = {openapi: '3.0.3', paths: {'/pets': {get: {responses: {
    default: {content: {'application/problem+json': {schema: {type: 'string', example: 'problem'}}}},
  }}}}};
  t.equal(snippets.getResponseSample(fallback, '/pets', 'get', 'default'), 'problem');
  t.equal(snippets.getResponseSample(fallback, '/missing', 'get', 'default'), null);
  t.equal(snippets.getResponseSample(fallback, '/pets', 'post', 'default'), null);
  t.equal(snippets.getResponseSample(fallback, '/pets', 'get', '404'), null);
  t.equal(snippets.getResponseSample(null, '/pets', 'get', '200'), null);
  t.equal(snippets.httpStatusCodes[404], 'Not Found');
  t.end();
});

function document(operation = {}, parameters = []) {
  return { openapi: '3.0.3', servers: [{ url: 'https://example.com' }], paths: { '/pets/{id}': { parameters, get: { description: 'Find pets', ...operation } } } };
}
const parameter = (name, location, schema = { type: 'string' }) => ({ name, in: location, schema });

test('media examples preserve falsy values and take precedence over schema samples', t => {
  for (const example of [false, 0, '', null]) {
    const media = { example, schema: { type: 'string' } };
    const spec = document({
      requestBody: { content: { 'application/json': media } },
      responses: { 200: { content: { 'application/json': media } } },
    });
    const request = har.getEndpoint(spec, '/pets/{id}', 'get')[0];
    t.equal(request.postData.text, JSON.stringify(example));
    t.deepEqual(request.headers, [{ name: 'content-type', value: 'application/json' }]);
    t.equal(snippets.getResponseSample(spec, '/pets/{id}', 'get', 200), example);
  }
  t.end();
});

test('request and response media share named example selection and local references', t => {
  const media = { examples: {
    external: { externalValue: 'https://example.invalid/later.json' },
    named: { $ref: '#/components/examples/a~1b' },
    other: { value: { id: 9 } },
  } };
  const spec = document({
    requestBody: { content: { 'application/json': media } },
    responses: { 200: { $ref: '#/components/responses/Example' } },
  });
  spec.components = {
    examples: { 'a/b': { value: { id: 1 } } },
    responses: { Example: { content: { 'application/json': media } } },
  };
  const request = har.getEndpoint(spec, '/pets/{id}', 'get', { payloads: { id: 2 } })[0];
  t.equal(request.postData.text, '{"id":2}');
  t.deepEqual(snippets.getResponseSample(spec, '/pets/{id}', 'get', 200), { id: 1 });
  media.examples = { unresolved: { $ref: '#/components/examples/missing' } };
  media.schema = { type: 'string', example: 'fallback' };
  t.equal(har.getEndpoint(spec, '/pets/{id}', 'get')[0].postData.text, '"fallback"');
  t.equal(snippets.getResponseSample(spec, '/pets/{id}', 'get', 200), 'fallback');
  t.end();
});

test('HAR defaults and operation discovery skip path metadata', t => {
  const spec = document({}, [parameter('id', 'path')]);
  spec.paths['/pets/{id}'].summary = 'Pets';
  spec.paths['/pets/{id}']['x-extension'] = true;
  spec.paths['/pets/{id}'].servers = [{ url: 'https://path.example.com' }];
  const result = har.getAll(spec);
  t.equal(result.length, 1);
  t.equal(result[0].method, 'GET');
  t.equal(result[0].hars[0].url, 'https://path.example.com/pets/%7Bid%7D');
  t.deepEqual(har.getAll({ paths: {} }), []);
  t.end();
});

test('path substitutions serialize examples, supplied values and repeated placeholders', t => {
  const spec = document({}, [{ ...parameter('id', 'path'), example: 'a b' }]);
  t.equal(har.getEndpoint(spec, '/pets/{id}', 'get')[0].url, 'https://example.com/pets/a%20b');
  t.equal(har.getEndpoint(spec, '/pets/{id}', 'get', { pathParameters: { id: 0 } })[0].url, 'https://example.com/pets/0');
  spec.paths['/pets/{id}/{id}'] = spec.paths['/pets/{id}'];
  t.equal(har.getEndpoint(spec, '/pets/{id}/{id}', 'get', { pathParameters: { id: 'a/b?#' } })[0].url, 'https://example.com/pets/a%2Fb%3F%23/a%2Fb%3F%23');
  t.end();
});

test('query and regular header options preserve falsy overrides and legacy query options', t => {
  const spec = document({}, [parameter('id', 'path'), { ...parameter('count', 'query', { type: 'integer' }), example: 9 }, { ...parameter('X-Enabled', 'header'), example: 'yes' }]);
  t.deepEqual(har.getEndpoint(spec, '/pets/{id}', 'get', { count: 0 })[0].queryString, [{ name: 'count', value: '0' }]);
  const result = har.getEndpoint(spec, '/pets/{id}', 'get', { queryParameters: { count: false }, headers: { 'X-Enabled': '' } })[0];
  t.deepEqual(result.queryString, [{ name: 'count', value: 'false' }]);
  t.deepEqual(result.headers, [{ name: 'X-Enabled', value: '' }]);
  t.end();
});

test('explicit false explode survives default form serialization', t => {
  for (const location of ['query', 'cookie']) {
    t.deepEqual(har.createHarParameterObjects({ name: 'id', in: location, explode: false }, [1, 2]), [{ name: 'id', value: '1,2' }]);
    t.deepEqual(har.createHarParameterObjects({ name: 'id', in: location, explode: false }, { a: 1, b: 2 }), [{ name: 'id', value: 'a,1,b,2' }]);
  }
  t.deepEqual(har.createHarParameterObjects({ name: 'filter', in: 'query', style: 'deepObject' }, { active: false }), [{ name: 'filter[active]', value: 'false' }]);
  t.throws(() => har.createHarParameterObjects({ name: 'id' }, 1));
  t.end();
});

test('payload overrides replace falsy fields and form text matches serialized fields', t => {
  const schema = { type: 'object', properties: { zero: { type: 'number', example: 0 }, off: { type: 'boolean', example: false }, empty: { type: 'string', example: '' }, ignored: { type: 'string', readOnly: true } } };
  const spec = document({ requestBody: { content: { 'application/json': { schema }, 'application/x-www-form-urlencoded': { schema }, 'multipart/form-data': { schema } } } });
  const result = har.getEndpoint(spec, '/pets/{id}', 'get', { payloads: { zero: 2, off: true, empty: 'a b', unknown: 'no' } });
  t.deepEqual(JSON.parse(result[0].postData.text), { zero: 2, off: true, empty: 'a b' });
  t.equal(result[1].postData.text, 'zero=2&off=true&empty=a+b');
  t.deepEqual(result[2].postData.params, [{ name: 'zero', value: '2' }, { name: 'off', value: 'true' }, { name: 'empty', value: 'a b' }]);
  t.equal(result[0].comment, 'application/json');
  t.match(har.getEndpoint(spec, '/pets/{id}', 'get', {}, undefined, true)[0].postData.text, /\n  "zero"/);
  t.end();
});

test('references decode JSON pointer tokens without mutating schemas or request bodies', t => {
  const spec = document({ requestBody: { $ref: '#/components/requestBodies/a~1b' } }, [{ $ref: '#/components/parameters/q' }]);
  spec.components = { parameters: { q: { name: 'q', in: 'query', schema: { $ref: '#/components/schemas/Q' } } }, schemas: { Q: { type: 'integer', default: 0 } }, requestBodies: { 'a/b': { content: { 'application/json': { schema: { type: 'object', properties: { id: { type: 'integer' } } } } } } } };
  const before = JSON.stringify(spec);
  const result = har.getEndpoint(spec, '/pets/{id}', 'get');
  t.deepEqual(result[0].queryString, [{ name: 'q', value: '0' }]);
  t.deepEqual(JSON.parse(result[0].postData.text), { id: 0 });
  t.equal(JSON.stringify(spec), before);
  t.end();
});

test('Swagger root security and OAS operation security produce independent credentials', t => {
  const swagger = { swagger: '2.0', host: 'example.com', paths: { '/pets': { get: {} } }, securityDefinitions: { key: { type: 'apiKey', name: 'X-Key', in: 'header' } }, security: [{ key: [] }] };
  t.deepEqual(har.getEndpoint(swagger, '/pets', 'get', { headers: { 'X-Key': 'secret' } })[0].headers, [{ name: 'X-Key', value: 'secret' }]);
  const spec = document({ security: [{ bearer: [], key: [] }] });
  spec.components = { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' }, key: { type: 'apiKey', name: 'X-Key', in: 'header' } } };
  t.deepEqual(har.getEndpoint(spec, '/pets/{id}', 'get', { headers: { bearer: 'token', 'X-Key': 'secret' } })[0].headers, [{ name: 'Authorization', value: 'Bearer token' }, { name: 'X-Key', value: 'secret' }]);
  spec.security = [{ bearer: [] }];
  spec.paths['/pets/{id}'].get.security = [];
  t.deepEqual(har.getEndpoint(spec, '/pets/{id}', 'get')[0].headers, []);
  t.end();
});

test('invalid endpoints, references and targets fail visibly', t => {
  t.throws(() => har.getEndpoint(document(), '/missing', 'get'), /endpoint/i);
  t.throws(() => har.getEndpoint(document(), '/pets/{id}', 'post'), /endpoint/i);
  const spec = document({}, [{ $ref: '#/components/parameters/missing' }]);
  t.throws(() => har.getAll(spec), /reference/i);
  t.throws(() => snippets.getEndpointSnippets(document(), '/pets/{id}', 'get', ['invalid']), /Invalid target/);
  t.end();
});

test('snippet output preserves metadata and resource sorting', t => {
  const spec = document({}, [{ ...parameter('id', 'path'), example: 1 }]);
  const result = snippets.getEndpointSnippets(spec, '/pets/{id}', 'get', ['shell_curl']);
  t.equal(result.description, 'Find pets');
  t.equal(result.resource, 'pets');
  t.equal(result.method, 'GET');
  t.equal(result.snippets[0].id, 'shell_curl');
  t.match(result.snippets[0].content, /https:\/\/example.com\/pets\/1/);
  spec.paths['/animals'] = { delete: {}, get: {}, post: {}, options: {}, head: {} };
  t.deepEqual(snippets.getSnippets(spec, ['shell']).map(item => [item.resource, item.method]), [['animals', 'GET'], ['animals', 'POST'], ['animals', 'DELETE'], ['animals', 'OPTIONS'], ['animals', 'HEAD'], ['pets', 'GET']]);
  t.end();
});

test('security credentials cover basic, bearer, oauth and missing definitions', t => {
  for (const [definition, headerName, placeholder, options, supplied] of [
    [{ type: 'basic' }, 'Authorization', 'Basic REPLACE_BASIC_AUTH', { basic: 'secret' }, 'Basic secret'],
    [{ type: 'http', scheme: 'basic' }, 'Authorization', 'Basic REPLACE_BASIC_AUTH', { basic: '' }, 'Basic '],
    [{ type: 'oauth2' }, 'Authorization', 'Bearer REPLACE_BEARER_TOKEN', { bearer: 'secret' }, 'Bearer secret'],
    [{ type: 'http', scheme: 'bearer' }, 'Authorization', 'Bearer REPLACE_BEARER_TOKEN', { bearer: '' }, 'Bearer '],
    [{ type: 'apiKey', in: 'header', name: 'X-Key' }, 'X-Key', 'REPLACE_KEY_VALUE', { 'X-Key': '' }, ''],
  ]) {
    const spec = document({ security: [{ auth: [] }] });
    spec.components = { securitySchemes: { auth: definition } };
    t.deepEqual(har.getEndpoint(spec, '/pets/{id}', 'get')[0].headers, [{ name: headerName, value: placeholder }]);
    t.deepEqual(har.getEndpoint(spec, '/pets/{id}', 'get', { headers: options })[0].headers, [{ name: headerName, value: supplied }]);
  }
  t.throws(() => har.getEndpoint(document({ security: [{ missing: [] }] }), '/pets/{id}', 'get'), /Unknown security scheme/);
  t.end();
});

test('base URL overrides, Swagger produces and payload sampling errors are observable', t => {
  const spec = { swagger: '2.0', host: 'example.com', basePath: '/', produces: ['application/json'], paths: { '/pets': { post: { consumes: ['application/xml'], parameters: [{ in: 'body', name: 'body', schema: { type: 'object', properties: { count: { type: 'integer', default: 0 } } } }] } } } };
  const result = har.getEndpoint(spec, '/pets', 'post', { payloads: { count: 3 } }, 'https://override.example.com/', true)[0];
  t.equal(result.url, 'https://override.example.com/pets');
  t.deepEqual(result.headers[0], { name: 'accept', value: 'application/json' });
  t.deepEqual(JSON.parse(result.postData.text), { count: 3 });
  spec.paths['/pets'].post.parameters[0].schema = { $ref: '#/missing' };
  t.throws(() => har.getAll(spec));
  t.end();
});

test('test runner propagates assertion and uncaught exception failures', t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'snippet-runner-'));
  const fixture = path.join(directory, 'probe.js');
  try {
    for (const source of [
      `require(${JSON.stringify(require.resolve('tape'))})('failure probe', t => { t.equal(1, 2); t.end(); });`,
      'throw new Error("failure probe");',
    ]) {
      fs.writeFileSync(fixture, source);
      const result = spawnSync(process.execPath, [path.join(__dirname, 'run.js'), fixture], { encoding: 'utf8' });
      t.equal(result.status, 1);
      t.match(result.stdout + result.stderr, /failure probe/);
    }
  } finally {
    fs.unlinkSync(fixture);
    fs.rmdirSync(directory);
  }
  t.end();
});

test('prototype-named parameters retain examples and explicit values across locations', t => {
  for (const name of ['__proto__', 'constructor', 'toString']) {
    for (const location of ['query', 'header', 'cookie']) {
      const spec = document({}, [{ ...parameter(name, location), example: 'document-value' }]);
      const collection = { query: 'queryString', header: 'headers', cookie: 'cookies' }[location];
      t.deepEqual(har.getEndpoint(spec, '/pets/{id}', 'get')[0][collection],
        [{ name, value: 'document-value' }], `${location} ${name} uses its declared example`);
      if (location !== 'cookie') {
        const values = JSON.parse(`{"${name}":"provided-value"}`);
        const options = location === 'query' ? { queryParameters: values } : { headers: values };
        t.deepEqual(har.getEndpoint(spec, '/pets/{id}', 'get', options)[0][collection],
          [{ name, value: 'provided-value' }], `${location} ${name} preserves own override`);
      }
    }
  }
  t.end();
});

test('operation parameters override prototype-named path-level parameters safely', t => {
  const spec = document({ parameters: [{ ...parameter('__proto__', 'query'), example: 'operation' }] },
    [{ ...parameter('__proto__', 'query'), example: 'path' }, { ...parameter('other', 'query'), example: 'retained' }]);
  t.deepEqual(har.getEndpoint(spec, '/pets/{id}', 'get')[0].queryString,
    [{ name: '__proto__', value: 'operation' }, { name: 'other', value: 'retained' }]);
  t.end();
});

test('prototype-named API keys use placeholders and own overrides', t => {
  for (const name of ['__proto__', 'constructor', 'toString']) {
    const spec = document({ security: [{ auth: [] }] });
    spec.components = { securitySchemes: { auth: { type: 'apiKey', in: 'header', name } } };
    t.deepEqual(har.getEndpoint(spec, '/pets/{id}', 'get')[0].headers,
      [{ name, value: 'REPLACE_KEY_VALUE' }]);
    const headers = JSON.parse(`{"${name}":"own-key"}`);
    t.deepEqual(har.getEndpoint(spec, '/pets/{id}', 'get', { headers })[0].headers,
      [{ name, value: 'own-key' }]);
    t.equal(Object.getPrototypeOf(headers), Object.prototype, 'caller overrides keep their prototype');
  }
  t.end();
});

test('PowerShell snippets emit header, body and cookie values as verbatim literals', t => {
  const {HTTPSnippet} = require('httpsnippet');
  const {psLiteral} = require('../powershell');
  const har = {
    method: 'POST', url: 'http://127.0.0.1:8080/submissions', httpVersion: 'HTTP/1.1', queryString: [],
    cookies: [{name: 'c', value: "a'b$x"}],
    headers: [{name: 'Authorization', value: 'Bearer t0k$n`"'}, {name: 'Content-Type', value: 'application/json'}],
    headersSize: -1, bodySize: -1,
    postData: {mimeType: 'application/json', text: '{"a":"O\'Reilly $x \u2019"}'},
  };
  for (const client of ['restmethod', 'webrequest']) {
    const code = new HTTPSnippet(har).convert('powershell', client);
    t.ok(code.includes("$headers.Add('Authorization', 'Bearer t0k$n`\"')"), client + ': header is single-quoted');
    t.ok(code.includes("-Body '{\"a\":\"O''Reilly $x \u2019\u2019\"}'"), client + ': body quotes are doubled');
    t.ok(code.includes("$cookie.Value = 'a''b$x'"), client + ': cookie value is escaped');
    t.ok(code.includes("$cookie.Domain = '127.0.0.1'"), client + ': cookie domain has no port');
  }
  t.equal(psLiteral("it's"), "'it''s'");

  // When pwsh is available, check that PowerShell parses the literals back to the exact values.
  const {spawnSync} = require('node:child_process');
  const values = ['Bearer t0k$n`"', "O'Reilly $(whoami) \u2018x\u2019", 'a\r\nb'];
  const script = values.map(v => '[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(' +
    psLiteral(v) + ')) + "|")').join('\n');
  const fs = require('node:fs');
  const os = require('node:os');
  const dir = fs.mkdtempSync(require('node:path').join(os.tmpdir(), 'ps-literal-'));
  const file = require('node:path').join(dir, 'probe.ps1');
  fs.writeFileSync(file, '﻿' + script, 'utf8'); // BOM: Windows PowerShell reads BOM-less files as ANSI
  const run = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', file], {encoding: 'utf8'});
  fs.rmSync(dir, {recursive: true, force: true});
  if (run.error) {
    t.skip('pwsh not available');
  } else {
    const decoded = run.stdout.split('|').filter(Boolean).map(b => Buffer.from(b, 'base64').toString('utf8'));
    t.deepEqual(decoded, values, 'pwsh round-trips every literal');
  }
  t.end();
});
