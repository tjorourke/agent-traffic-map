import assert from 'node:assert/strict'
import { test } from 'node:test'
import { connection, connectRoute, hostOf, parseConnectLink } from '../src/shared/link'

const TOKEN = 'ab'.repeat(32)

test('reads the link the web app draws as a QR code', () => {
  // Exactly what the server writes: Go's url.Values.Encode puts token before url.
  const got = parseConnectLink(`agenttraffic://connect?token=${TOKEN}&url=https%3A%2F%2Fagent-traffic.example.com`)
  assert.deepEqual(got, { serverUrl: 'https://agent-traffic.example.com', token: TOKEN, host: 'agent-traffic.example.com' })
})

test('takes both spellings of the link, and a port', () => {
  for (const link of [
    `agenttraffic://connect?url=https%3A%2F%2Fa.example%3A8443&token=${TOKEN}`,
    `agenttraffic:///connect?url=https%3A%2F%2Fa.example%3A8443&token=${TOKEN}`,
    `AgentTraffic://connect/?url=https://a.example:8443/&token=${TOKEN}`,
    `  agenttraffic://connect?url=a.example:8443&token=${TOKEN}\n`,
  ]) {
    assert.deepEqual(parseConnectLink(link), { serverUrl: 'https://a.example:8443', token: TOKEN, host: 'a.example:8443' }, link)
  }
  assert.equal(parseConnectLink(`agenttraffic://connect?url=http%3A%2F%2F127.0.0.1%3A18080&token=${TOKEN}`)?.host, '127.0.0.1:18080')
})

test('refuses anything that is not a whole connect link', () => {
  for (const link of [
    '',
    'https://agent-traffic.example.com',
    `https://evil.example/connect?url=https%3A%2F%2Fa.example&token=${TOKEN}`,
    `agenttraffic://alerts?url=https%3A%2F%2Fa.example&token=${TOKEN}`,
    `agenttraffic://connect.evil?url=https%3A%2F%2Fa.example&token=${TOKEN}`,
    `agenttraffic://connect/more?url=https%3A%2F%2Fa.example&token=${TOKEN}`,
    'agenttraffic://connect',
    'agenttraffic://connect?url=https%3A%2F%2Fa.example',
    'agenttraffic://connect?url=https%3A%2F%2Fa.example&token=',
    `agenttraffic://connect?token=${TOKEN}`,
    `agenttraffic://connect?url=&token=${TOKEN}`,
    // Not a web address, or one that hides where it goes.
    `agenttraffic://connect?url=javascript%3Aalert(1)&token=${TOKEN}`,
    `agenttraffic://connect?url=ftp%3A%2F%2Fa.example&token=${TOKEN}`,
    `agenttraffic://connect?url=https%3A%2F%2Fgood.example%40evil.example&token=${TOKEN}`,
    `agenttraffic://connect?url=https%3A%2F%2Fa.example%3Fx%3D1&token=${TOKEN}`,
    `agenttraffic://connect?url=https%3A%2F%2Fa%20b.example&token=${TOKEN}`,
    // A token is one word.
    'agenttraffic://connect?url=https%3A%2F%2Fa.example&token=two%20words',
    'agenttraffic://connect?url=https%3A%2F%2Fa.example&token=line%0Abreak',
    `agenttraffic://connect?url=https%3A%2F%2Fa.example&token=${'x'.repeat(513)}`,
    // The same name twice, or an escape that is not one.
    `agenttraffic://connect?url=https%3A%2F%2Fa.example&url=https%3A%2F%2Fevil.example&token=${TOKEN}`,
    `agenttraffic://connect?url=https%3A%2F%2Fa.example&token=%E0%A4%A`,
    `agenttraffic://connect?url=https%3A%2F%2Fa.example&token=${TOKEN}${'x'.repeat(4096)}`,
  ]) {
    assert.equal(parseConnectLink(link), null, link.slice(0, 90))
  }
})

test('the host shown to the person is the one the token would go to', () => {
  assert.equal(hostOf('https://Agent-Traffic.Example.com/'), 'agent-traffic.example.com')
  assert.equal(hostOf('agent-traffic.example.com'), 'agent-traffic.example.com')
  assert.equal(hostOf('http://[::1]:18080'), '[::1]:18080')
  assert.equal(hostOf('https://good.example@evil.example'), '')
  assert.equal(hostOf('https://a.example#@b.example'), '')
  assert.equal(hostOf(''), '')
})

test('a connection is checked the same way wherever it came from', () => {
  assert.deepEqual(connection(' https://a.example/ ', TOKEN), { serverUrl: 'https://a.example', token: TOKEN, host: 'a.example' })
  assert.equal(connection('https://a.example', ''), null)
  assert.equal(connection('', TOKEN), null)
})

test('the route for the Connect screen round-trips', () => {
  const c = parseConnectLink(`agenttraffic://connect?url=https%3A%2F%2Fa.example%3A8443&token=a%2Bb%2Fc%3D`)!
  assert.equal(c.token, 'a+b/c=')
  const route = connectRoute(c)
  assert.equal(route, '/connect?url=https%3A%2F%2Fa.example%3A8443&token=a%2Bb%2Fc%3D')
  assert.deepEqual(parseConnectLink('agenttraffic://' + route), c)
})
