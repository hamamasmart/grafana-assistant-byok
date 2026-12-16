import { mcpResult } from './mcpResult';

describe('mcpResult', () => {
  it('keeps text as text', () => {
    expect(
      mcpResult(
        [
          { type: 'text', text: 'a' },
          { type: 'text', text: 'b' },
        ],
        false
      )
    ).toEqual({
      text: 'a\nb',
      isError: false,
    });
    expect(mcpResult([], true)).toEqual({ text: '(no output)', isError: true });
  });

  it('sends an image as an image, not as base64 text', () => {
    const r = mcpResult([{ type: 'image', data: 'AAAA', mimeType: 'image/jpeg' }], false);
    expect(r.image).toBe('data:image/jpeg;base64,AAAA');
    expect(r.text).not.toContain('AAAA');
    expect(r.historyText).toContain("images aren't kept");
  });
});
