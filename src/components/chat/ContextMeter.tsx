import React from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Button, Text, Toggletip, useStyles2, useTheme2 } from '@grafana/ui';
import { formatTokens } from '../../assistant/budget';
import type { ContextInfo } from './useAssistant';

const COLORS: Record<string, string> = {
  instructions: 'blue',
  orgRules: 'purple',
  userRules: 'purple',
  tools: 'orange',
  pageContext: 'yellow',
  conversation: 'green',
  toolResults: 'red',
  images: 'text',
};

/** How full the context is, what fills it, and the context size to use. */
export function ContextMeter({
  info,
  onSizeChange,
  onCompact,
  disabled,
}: {
  info: ContextInfo;
  onSizeChange: (size: number) => void;
  onCompact?: () => void;
  disabled?: boolean;
}) {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const budget = info.size - info.reserve;
  const pct = Math.min(100, Math.round((info.total / Math.max(1, budget)) * 100));
  const color =
    pct >= 90 ? theme.colors.error.main : pct >= 70 ? theme.colors.warning.main : theme.colors.text.secondary;
  const colorOf = (key: string) =>
    COLORS[key] === 'text' ? theme.colors.text.secondary : theme.visualization.getColorByName(COLORS[key]);
  const r = 7;
  const circ = 2 * Math.PI * r;

  const content = (
    <div className={styles.panel} data-testid="context-details">
      <div className={styles.headline}>
        <Text weight="medium">
          ~{formatTokens(info.total)} of {formatTokens(budget)} tokens ({pct}%)
        </Text>
        <Text color="secondary" variant="bodySmall">
          Context size {formatTokens(info.size)}; {formatTokens(info.reserve)} kept free for the answer.
        </Text>
      </div>
      <div className={styles.bar} aria-hidden>
        {info.parts.map((p) => (
          <span
            key={p.key}
            style={{ width: `${(p.tokens / Math.max(budget, info.total)) * 100}%`, background: colorOf(p.key) }}
          />
        ))}
      </div>
      <table className={styles.table}>
        <tbody>
          {info.parts.map((p) => (
            <tr key={p.key} title={p.detail}>
              <td>
                <span className={styles.dot} style={{ background: colorOf(p.key) }} />
                {p.label}
                {p.detail && <span className={styles.detail}> · {p.detail}</span>}
              </td>
              <td className={styles.num}>{formatTokens(p.tokens)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {info.size < info.minSize && (
        <Text color="warning" variant="bodySmall">
          This size is too small for the instructions and tool definitions (~{formatTokens(info.minSize)}); requests
          will be larger than it.
        </Text>
      )}
      <div className={styles.compact}>
        <Text color="secondary" variant="bodySmall">
          {info.compacted
            ? `Earlier messages (~${formatTokens(info.compacted.tokensBefore)}) are summarized for the model. `
            : ''}
          Above 80% of the context, older messages are summarized automatically.
        </Text>
        {onCompact && (
          <Button
            size="sm"
            variant="secondary"
            icon="compress-arrows"
            disabled={disabled || !info.canCompact}
            onClick={onCompact}
          >
            Compact now
          </Button>
        )}
      </div>
      {info.lastActual !== undefined && (
        <Text color="secondary" variant="bodySmall">
          The last request used {info.lastActual.toLocaleString()} prompt tokens (reported by the provider).
          {info.lastTrimmed && ' Older parts of the conversation were shortened to fit.'}
        </Text>
      )}
      <div className={styles.sizes}>
        <Text variant="bodySmall" weight="medium">
          Context size
        </Text>
        <div className={styles.sizeButtons} role="radiogroup" aria-label="Context size">
          {info.options.map((o) => (
            <button
              key={o}
              type="button"
              role="radio"
              aria-checked={o === info.size}
              className={cx(styles.size, o === info.size && styles.sizeActive)}
              onClick={() => onSizeChange(o)}
              disabled={disabled || (o < info.minSize && o !== info.size)}
              title={
                o < info.minSize
                  ? `Too small: instructions and tool definitions alone need about ${formatTokens(info.minSize)}`
                  : o === info.contextLength
                    ? 'The model’s full context window'
                    : undefined
              }
            >
              {formatTokens(o)}
              {o === info.contextLength && info.options.length > 1 ? ' (max)' : ''}
            </button>
          ))}
        </div>
        <Text color="secondary" variant="bodySmall">
          Smaller is faster and cheaper. When a conversation outgrows it, older tool results are shortened first, then
          the oldest messages are left out. Estimates; counts reported by the provider calibrate them.
        </Text>
      </div>
    </div>
  );

  return (
    <Toggletip content={content} placement="top-end" closeButton={false} fitContent>
      <button
        type="button"
        className={styles.meter}
        aria-label={`Context: ${pct}% used`}
        title={`Context: ${pct}% of ${formatTokens(budget)} used`}
      >
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden>
          <circle cx="9" cy="9" r={r} fill="none" stroke={theme.colors.border.medium} strokeWidth="2.5" />
          <circle
            cx="9"
            cy="9"
            r={r}
            fill="none"
            stroke={color}
            strokeWidth="2.5"
            strokeDasharray={`${(pct / 100) * circ} ${circ}`}
            strokeLinecap="round"
            transform="rotate(-90 9 9)"
          />
        </svg>
        <span style={{ color }}>{pct}%</span>
      </button>
    </Toggletip>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  meter: css({
    display: 'inline-flex',
    alignItems: 'center',
    gap: theme.spacing(0.5),
    background: 'none',
    border: 'none',
    padding: theme.spacing(0, 0.5),
    height: 28,
    borderRadius: theme.shape.radius.default,
    cursor: 'pointer',
    fontSize: theme.typography.bodySmall.fontSize,
    fontVariantNumeric: 'tabular-nums',
    flexShrink: 0,
    '&:hover': { background: theme.colors.action.hover },
  }),
  panel: css({ display: 'flex', flexDirection: 'column', gap: theme.spacing(1.5), width: 340, maxWidth: '80vw' }),
  headline: css({ display: 'flex', flexDirection: 'column', gap: theme.spacing(0.25) }),
  bar: css({
    display: 'flex',
    height: 8,
    borderRadius: 4,
    overflow: 'hidden',
    background: theme.colors.background.secondary,
    '& > span': { display: 'block', height: '100%', minWidth: 2 },
  }),
  table: css({
    width: '100%',
    fontSize: theme.typography.bodySmall.fontSize,
    td: { padding: theme.spacing(0.25, 0), verticalAlign: 'top' },
  }),
  dot: css({ display: 'inline-block', width: 8, height: 8, borderRadius: 2, marginRight: theme.spacing(1) }),
  detail: css({ color: theme.colors.text.secondary }),
  num: css({ textAlign: 'right', fontVariantNumeric: 'tabular-nums', paddingLeft: theme.spacing(2) }),
  compact: css({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: theme.spacing(1) }),
  sizes: css({
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(0.75),
    borderTop: `1px solid ${theme.colors.border.weak}`,
    paddingTop: theme.spacing(1.5),
  }),
  sizeButtons: css({ display: 'flex', flexWrap: 'wrap', gap: theme.spacing(0.5) }),
  size: css({
    border: `1px solid ${theme.colors.border.medium}`,
    background: 'none',
    color: theme.colors.text.primary,
    borderRadius: theme.shape.radius.pill,
    padding: theme.spacing(0.25, 1),
    fontSize: theme.typography.bodySmall.fontSize,
    cursor: 'pointer',
    '&:hover:not(:disabled)': { background: theme.colors.action.hover },
    '&:disabled': { opacity: 0.5, cursor: 'not-allowed' },
  }),
  sizeActive: css({ borderColor: theme.colors.primary.border, background: theme.colors.primary.transparent }),
});
