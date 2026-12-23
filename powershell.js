/**
 * PowerShell snippet generator that replaces httpsnippet's powershell
 * restmethod/webrequest converters.
 *
 * httpsnippet 3.x emits header values inside double-quoted strings (so `$name`
 * and `$(...)` are expanded by PowerShell) and pastes the request body and
 * cookie values into single-quoted strings without escaping (so a `'` ends the
 * string). Every value here is emitted as a single-quoted (verbatim) literal.
 */
'use strict';

const {targets, getHeader} = require('httpsnippet');

// PowerShell treats the typographic single quotes as `'` too; each is escaped
// by doubling it, so double all four.
const psLiteral = function (value) {
  return "'" + String(value).replace(/['‘’‚‛]/g, (q) => q + q) + "'";
};

const METHODS = ['DEFAULT', 'DELETE', 'GET', 'HEAD', 'MERGE', 'OPTIONS', 'PATCH', 'POST', 'PUT', 'TRACE'];

const generatePowershellConvert = function (command) {
  return function ({method, headersObj, cookies, uriObj, fullUrl, postData, allHeaders}) {
    const lines = [];
    const options = [];
    const methodArg = METHODS.includes(method.toUpperCase()) ? '-Method' : '-CustomMethod';

    const headers = Object.keys(headersObj).filter((key) => key !== 'connection');
    if (headers.length) {
      lines.push('$headers=@{}');
      for (const key of headers) {
        lines.push('$headers.Add(' + psLiteral(key) + ', ' + psLiteral(headersObj[key]) + ')');
      }
      options.push('-Headers $headers');
    }

    if (cookies.length) {
      lines.push('$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession');
      for (const cookie of cookies) {
        lines.push('$cookie = New-Object System.Net.Cookie');
        lines.push('$cookie.Name = ' + psLiteral(cookie.name));
        lines.push('$cookie.Value = ' + psLiteral(cookie.value));
        lines.push('$cookie.Domain = ' + psLiteral(uriObj.hostname || uriObj.host));
        lines.push('$session.Cookies.Add($cookie)');
      }
      options.push('-WebSession $session');
    }

    if (postData.text) {
      options.push('-ContentType ' + psLiteral(getHeader(allHeaders, 'content-type')));
      options.push('-Body ' + psLiteral(postData.text));
    }

    lines.push(
      '$response = ' + command + ' -Uri ' + psLiteral(fullUrl) + ' ' + methodArg + ' ' +
        psLiteral(method) + (options.length ? ' ' + options.join(' ') : '')
    );
    return lines.join('\n');
  };
};

const install = function () {
  const clients = targets.powershell && targets.powershell.clientsById;
  if (!clients) return;
  if (clients.restmethod) clients.restmethod.convert = generatePowershellConvert('Invoke-RestMethod');
  if (clients.webrequest) clients.webrequest.convert = generatePowershellConvert('Invoke-WebRequest');
};

module.exports = {psLiteral, generatePowershellConvert, install};
