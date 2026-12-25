// A store source on one document answers [{id, rows, n, at}]; rows is JSON array text. A missing document or malformed rows throws, so the dataset reads as failed, never as a true zero.
const parseRows = ({ answer }) => {
  const d = Array.isArray(answer) ? answer[0] : answer;
  if (!d || typeof d.rows !== 'string') throw new Error('status rows document missing');
  return JSON.parse(d.rows);
};
dash.loader('overview', { description: 'Campaign state, headline and stage counts', fn: parseRows });
dash.loader('moves', { description: 'What needs the owner next', fn: parseRows });
dash.loader('blockers', { description: 'What is stopping work', fn: parseRows });
dash.loader('board', { description: 'Every issue as a card, by stage', fn: parseRows });
dash.loader('streams', { description: 'Parallel work streams', fn: parseRows });
dash.loader('scope', { description: 'The recorded scope of the campaign', fn: parseRows });
dash.loader('config', { description: 'Campaign configuration rows', fn: parseRows });
dash.loader('decisions', { description: 'Decision journal: owner, parked, Pareto, route and implementation records', fn: parseRows });
dash.loader('links', { description: 'Links to the campaign artifacts', fn: parseRows });
dash.loader('budget', { description: 'Usage budget rows', fn: parseRows });
dash.loader('run', { description: 'Run route, decisions mode and coordination role', fn: parseRows });
dash.loader('pending', { description: 'Owner decisions parked for the next decide round', fn: parseRows });
