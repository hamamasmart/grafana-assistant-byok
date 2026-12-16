import React, { useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Icon, useStyles2 } from '@grafana/ui';
import { Markdown } from './Markdown';

/** Marks where the model's view of the conversation starts; earlier messages are summarized. */
export function SummaryDivider({ summary }: { summary: string }) {
  const styles = useStyles2(getStyles);
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.wrap} data-testid="summary-divider">
      <button type="button" className={styles.line} onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon name="compress-arrows" size="sm" />
        <span>Messages above are summarized for the assistant to save context</span>
        <Icon name={open ? 'angle-up' : 'angle-down'} size="sm" />
      </button>
      {open && (
        <div className={styles.summary}>
          <Markdown text={summary} />
        </div>
      )}
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  wrap: css({ margin: theme.spacing(1.5, 0) }),
  line: css({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    width: '100%',
    background: 'none',
    border: 'none',
    padding: 0,
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
    cursor: 'pointer',
    '&::before, &::after': { content: '""', flex: 1, borderTop: `1px dashed ${theme.colors.border.medium}` },
  }),
  summary: css({
    marginTop: theme.spacing(1),
    padding: theme.spacing(1, 1.5),
    background: theme.colors.background.secondary,
    borderRadius: theme.shape.radius.default,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
});
