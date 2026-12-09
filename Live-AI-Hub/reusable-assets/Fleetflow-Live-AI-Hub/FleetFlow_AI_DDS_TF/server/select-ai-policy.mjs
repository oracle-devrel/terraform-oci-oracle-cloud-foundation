const owner = 'FLEETFLOWUSER';

const sharedTools = {
  FLEETFLOW_AZURE_SUBSCRIPTION_TOOL: 'FLEETFLOW_AGENT_AZURE_SUBSCRIPTION_CONTEXT',
  FLEETFLOW_DATABRICKS_ROUTE_RISK_TOOL: 'FLEETFLOW_AGENT_DATABRICKS_ROUTE_RISK',
};

export const selectAiTeams = Object.freeze({
  review: Object.freeze({
    name: 'FLEETFLOW_AI_AGENT_TEAM', entry: 'FLEETFLOW_AGENT_RUN_REVIEW',
    agent: 'FLEETFLOW_AI_AGENT', task: 'FLEETFLOW_ROUTE_REVIEW_TASK',
    tools: Object.freeze({
      ...sharedTools,
      FLEETFLOW_TRIP_CONTEXT_TOOL: 'FLEETFLOW_AGENT_TRIP_CONTEXT',
      FLEETFLOW_MONGODB_DRIVER_STATUS_TOOL: 'FLEETFLOW_AGENT_MONGODB_DRIVER_STATUS',
      FLEETFLOW_LIVE_REVIEW_CONTEXT_TOOL: 'FLEETFLOW_AGENT_LIVE_REVIEW_CONTEXT',
      FLEETFLOW_APPROVAL_CONTEXT_TOOL: 'FLEETFLOW_AGENT_APPROVAL_CONTEXT',
    }),
  }),
  'trip-status': Object.freeze({
    name: 'FLEETFLOW_TRIP_STATUS_TEAM', entry: 'FLEETFLOW_TRIP_STATUS_AGENT_RUN',
    agent: 'FLEETFLOW_TRIP_STATUS_AGENT', task: 'FLEETFLOW_TRIP_STATUS_TASK',
    tools: Object.freeze({
      ...sharedTools,
      FLEETFLOW_TRIP_ROUTING_RECOMMENDATION_TOOL: 'FLEETFLOW_TRIP_ROUTING_RECOMMENDATION',
      FLEETFLOW_ARCGIS_ROUTE_TOOL: 'FLEETFLOW_ARCGIS_ROUTE_RECOMMENDATION',
      FLEETFLOW_MONGODB_DRIVER_STATUS_BY_NAME_TOOL: 'FLEETFLOW_MONGODB_DRIVER_STATUS_BY_NAME',
    }),
  }),
});

export function selectAiRoutineRights(names, { administrator = false } = {}) {
  const binds = { owner };
  const parameters = names.map((name, index) => {
    const key = `name${index}`;
    binds[key] = name;
    return `:${key}`;
  });
  const dictionary = administrator ? 'DBA' : 'ALL';
  return { sql: `SELECT p.object_name AS "routine", p.authid AS "rights", o.status AS "status"
    FROM ${dictionary}_PROCEDURES p
    JOIN ${dictionary}_OBJECTS o ON o.object_id = p.object_id AND o.owner = p.owner
    WHERE p.owner = :owner AND p.object_name IN (${parameters.join(', ')})
      AND p.procedure_name IS NULL AND o.object_type = 'FUNCTION'`, binds };
}

export function teamRoutines(team) {
  return [team.entry, ...Object.values(team.tools)];
}

export function unverifiedSelectAiRoutines(rows, names) {
  return names.filter(name => {
    const matching = rows.filter(row => row.routine === name);
    return matching.length !== 1 || matching[0].rights !== 'CURRENT_USER' || matching[0].status !== 'VALID';
  });
}
