import { config } from '@grafana/runtime';
import { grafanaPath } from './constants';

jest.mock('@grafana/runtime', () => ({ config: { appSubUrl: '' } }));

describe('grafanaPath', () => {
  it('adds the sub-path Grafana is served under', () => {
    config.appSubUrl = '';
    expect(grafanaPath('/api/user')).toBe('/api/user');
    config.appSubUrl = '/grafana';
    expect(grafanaPath('/api/user')).toBe('/grafana/api/user');
    config.appSubUrl = '/grafana/';
    expect(grafanaPath('/api/plugins/x/resources/chat/completions')).toBe(
      '/grafana/api/plugins/x/resources/chat/completions'
    );
  });
});
