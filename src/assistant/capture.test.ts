import { findPanel, listPanels } from './capture';

jest.mock('html-to-image', () => ({ toJpeg: jest.fn() }));

function panel(id: string, title: string) {
  // As Grafana 13 renders them: both attributes are "panel-<id>".
  return `<div data-viz-panel-key="panel-${id}" data-viz-panel-id="panel-${id}"><section data-testid="data-testid Panel header ${title}"></section></div>`;
}

describe('panel lookup', () => {
  beforeEach(() => {
    document.body.innerHTML =
      panel('2', 'Dissolved oxygen (mg/L)') + panel('7', 'Water pH') + panel('9', 'pH over time');
  });

  it('lists panels with ids and titles', () => {
    expect(listPanels().map((p) => [p.id, p.title])).toEqual([
      ['2', 'Dissolved oxygen (mg/L)'],
      ['7', 'Water pH'],
      ['9', 'pH over time'],
    ]);
  });

  it('finds by id, exact title, then partial title', () => {
    const panels = listPanels();
    expect(findPanel(panels, '9')?.title).toBe('pH over time');
    expect(findPanel(panels, 'panel-2')?.id).toBe('2');
    expect(findPanel(panels, 'water ph')?.id).toBe('7');
    expect(findPanel(panels, 'oxygen')?.id).toBe('2');
    expect(findPanel(panels, 'nothing')).toBeUndefined();
  });
});
