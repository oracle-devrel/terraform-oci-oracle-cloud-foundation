import { selectAiRoutineRights, selectAiTeams, teamRoutines, unverifiedSelectAiRoutines } from './select-ai-policy.mjs';

function json(value) {
  try { return JSON.parse(value); }
  catch { return undefined; }
}

function oneEnabled(rows) {
  return rows.length === 1 && rows[0][0] === 'ENABLED';
}

function toolsMatch(value, approved, requireAll) {
  const entries = json(value);
  return Array.isArray(entries) && new Set(entries).size === entries.length
    && entries.every(tool => approved.includes(tool)) && (!requireAll || entries.length === approved.length);
}

export async function verifySelectAiPolicy(select) {
  const teams = Object.values(selectAiTeams);
  const routines = [...new Set(teams.flatMap(teamRoutines))];
  const rightsQuery = selectAiRoutineRights(routines, { administrator: true });
  const rights = (await select(rightsQuery.sql, rightsQuery.binds)).map(([routine, rights, status]) => ({ routine, rights, status }));
  const issues = [];
  const unverified = unverifiedSelectAiRoutines(rights, routines);
  if (unverified.length) issues.push(`${unverified.length}/${routines.length} wired routines are missing, invalid, or lack invoker rights.`);

  const grants = await select(`SELECT table_name FROM dba_tab_privs
    WHERE owner = 'FLEETFLOWUSER' AND privilege = 'EXECUTE' AND grantee = 'PUBLIC'`);
  if (grants.some(([name]) => routines.includes(name))) issues.push('A Select AI entry or tool function has PUBLIC execute access.');

  for (const team of teams) {
    const teamRows = await select(`SELECT status FROM dba_ai_agent_teams
      WHERE owner = 'FLEETFLOWUSER' AND agent_team_name = :name`, { name: team.name });
    const teamGraph = await select(`SELECT attribute_value FROM dba_ai_agent_team_attributes
      WHERE owner = 'FLEETFLOWUSER' AND agent_team_name = :name AND LOWER(attribute_name) = 'agents'`, { name: team.name });
    const assigned = json(teamGraph[0]?.[0]);
    if (!oneEnabled(teamRows) || teamGraph.length !== 1 || !Array.isArray(assigned) || assigned.length !== 1
        || assigned[0]?.name !== team.agent || assigned[0]?.task !== team.task) {
      issues.push(`${team.name} is disabled or its agent and task assignment has drifted.`);
    }

    const agentRows = await select(`SELECT status FROM dba_ai_agents
      WHERE owner = 'FLEETFLOWUSER' AND agent_name = :name`, { name: team.agent });
    const taskRows = await select(`SELECT status FROM dba_ai_agent_tasks
      WHERE owner = 'FLEETFLOWUSER' AND task_name = :name`, { name: team.task });
    const approved = Object.keys(team.tools);
    const agentTools = await select(`SELECT attribute_value FROM dba_ai_agent_attributes
      WHERE owner = 'FLEETFLOWUSER' AND agent_name = :name AND LOWER(attribute_name) = 'tools'`, { name: team.agent });
    const taskTools = await select(`SELECT attribute_value FROM dba_ai_agent_task_attributes
      WHERE owner = 'FLEETFLOWUSER' AND task_name = :name AND LOWER(attribute_name) = 'tools'`, { name: team.task });
    if (!oneEnabled(agentRows) || !oneEnabled(taskRows) || agentTools.length > 1
        || agentTools.some(([tools]) => !toolsMatch(tools, approved, false))
        || taskTools.length !== 1 || !toolsMatch(taskTools[0][0], approved, true)) {
      issues.push(`${team.name} has a disabled agent or task, or an unapproved tool assignment.`);
    }

    for (const [tool, routine] of Object.entries(team.tools)) {
      const toolRows = await select(`SELECT t.status, a.attribute_value FROM dba_ai_agent_tools t
        JOIN dba_ai_agent_tool_attributes a ON a.owner = t.owner AND a.tool_name = t.tool_name
        WHERE t.owner = 'FLEETFLOWUSER' AND t.tool_name = :name AND LOWER(a.attribute_name) = 'function'`, { name: tool });
      const target = String(toolRows[0]?.[1] ?? '').trim().toUpperCase();
      if (!oneEnabled(toolRows) || (target !== routine && target !== `FLEETFLOWUSER.${routine}`)) {
        issues.push(`${team.name} has a disabled tool or unapproved function mapping for ${tool}.`);
      }
    }
  }
  return issues;
}
