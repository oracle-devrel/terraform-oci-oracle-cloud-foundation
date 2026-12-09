import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server/dds-gateway.mjs';
import { configureLocalOracle, runWithIdentity } from '../server/end-user-oracle.mjs';
import { runFleetFlowAiAgentReview, runFleetFlowTripStatusAgent } from '../server/fleetflow-ai-agent.mjs';
import { selectAiTeams, teamRoutines } from '../server/select-ai-policy.mjs';
import { verifySelectAiPolicy } from '../server/verify-select-ai-policy.mjs';

const tripId = 'FF-RND-POLICY-1';
const answer = 'Verified fixture evidence.';
const denied = { code: 'FLEETFLOW_SELECT_AI_POLICY_UNVERIFIED', statusCode: 503 };

test('both Select AI routes and aliases default to unavailable before accessing Oracle', async t => {
  let databaseCalls = 0;
  configureLocalOracle(async () => { databaseCalls++; throw new Error('Unexpected Oracle call'); });
  const app = createApp({
    appOrigin: 'http://localhost', usesLocalDirectAuthentication: true,
    localEndUsers: ['fixture-operator'], sessionSecret: 'fixture Select AI session secret',
  }, async () => 'fixture-pool');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, cookie) => fetch(base + path, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
  const login = await post('/auth/local/login', { username: 'fixture-operator', password: 'fixture' });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  for (const prefix of ['/api', '/ords/fleetflow/api/v1']) {
    for (const route of ['review', 'trip-status']) {
      const path = `${prefix}/ai-agent/fleet-flow/${route}`;
      assert.equal((await post(path, { tripId })).status, 401);
      const response = await post(path, { tripId }, cookie);
      assert.equal(response.status, denied.statusCode);
      const details = await response.json();
      assert.equal(details.code, denied.code);
      assert.equal(details.correlationId, response.headers.get('x-correlation-id'));
    }
  }
  assert.equal(databaseCalls, 0);
});

test('Select AI checks entry and tool rights on the same Oracle connection before execution', async () => {
  let alterRights = rows => rows;
  let invocations = 0;
  configureLocalOracle(async identity => {
    assert.equal(identity.endUserName, 'fixture-operator');
    return { async getConnection() {
      let checkedThisConnection = false;
      return {
        async execute(sql, binds) {
          if (sql.includes('ALL_PROCEDURES')) {
            checkedThisConnection = true;
            assert.equal(binds.owner, 'FLEETFLOWUSER');
            const rows = Object.values(binds).slice(1).map(routine => ({ routine, rights: 'CURRENT_USER', status: 'VALID' }));
            return { rows: alterRights(rows) };
          }
          assert.ok(checkedThisConnection);
          assert.equal(binds.tripId, tripId);
          invocations++;
          return sql.includes('agent_review')
            ? { rows: [{ agent_review: JSON.stringify({ status: 'COMPLETED', tripId, reviewId: 'fixture', agentReview: answer }) }] }
            : { rows: [{ agent_markdown: answer }] };
        },
        async close() {},
      };
    } };
  });
  await runWithIdentity({ endUserName: 'fixture-operator', expiresAt: Date.now() + 60_000 }, async () => {
    const review = () => runFleetFlowAiAgentReview({ tripId, liveContext: {} });
    const tripStatus = () => runFleetFlowTripStatusAgent({ tripId });
    assert.equal((await review()).answer, answer);
    assert.equal((await tripStatus()).answer, answer);
    for (const failure of [
      rows => rows.map((row, index) => index === 0 ? { ...row, rights: 'DEFINER' } : row),
      rows => rows.map((row, index) => index === 1 ? { ...row, rights: 'DEFINER' } : row),
      rows => rows.map((row, index) => index === 1 ? { ...row, status: 'INVALID' } : row),
      rows => rows.slice(1),
    ]) {
      alterRights = failure;
      await assert.rejects(review(), denied);
      await assert.rejects(tripStatus(), denied);
    }
    assert.equal(invocations, 2);
  });
});

test('the Oracle release check flags team or tool drift and public execute grants', async () => {
  const teams = Object.values(selectAiTeams);
  let drift = false;
  const select = async (sql, binds) => {
    const team = teams.find(item => [item.name, item.agent, item.task].includes(binds?.name));
    if (sql.includes('DBA_PROCEDURES')) {
      return [...new Set(teams.flatMap(teamRoutines))].map(name => [name, 'CURRENT_USER', 'VALID']);
    }
    if (sql.includes('dba_tab_privs')) return drift ? [[teams[0].entry]] : [];
    if (sql.includes('dba_ai_agent_team_attributes')) return [[JSON.stringify([{ name: team.agent, task: team.task }])]];
    if (sql.includes('dba_ai_agent_attributes')) return [];
    if (sql.includes('dba_ai_agent_task_attributes')) {
      const tools = Object.keys(team.tools);
      if (drift) tools.push('UNAPPROVED_FIXTURE_TOOL');
      return [[JSON.stringify(tools)]];
    }
    if (sql.includes('dba_ai_agent_tool_attributes')) {
      const target = teams.find(item => Object.hasOwn(item.tools, binds.name)).tools[binds.name];
      return [['ENABLED', drift ? 'FLEETFLOWUSER.OTHER_FIXTURE_FUNCTION' : 'FLEETFLOWUSER.' + target]];
    }
    return [['ENABLED']];
  };
  assert.deepEqual(await verifySelectAiPolicy(select), []);
  drift = true;
  const issues = await verifySelectAiPolicy(select);
  assert.ok(issues.some(issue => issue.includes('PUBLIC execute')));
  assert.equal(issues.filter(issue => issue.includes('unapproved tool assignment')).length, 2);
  assert.ok(issues.some(issue => issue.includes('unapproved function mapping')));
});
