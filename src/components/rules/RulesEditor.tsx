import React, { useEffect, useState } from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Button, IconButton, Stack, Switch, Text, TextArea, useStyles2 } from '@grafana/ui';
import { Rule, cleanRules, newRuleId, sameRules } from '../../assistant/rules';

interface Props {
  rules: Rule[];
  /** Saves the rules; rejects with an error to show. */
  onSave?: (rules: Rule[]) => Promise<void>;
  /** Read-only list (e.g. org rules for non-admins). */
  readOnly?: boolean;
  placeholder?: string;
  emptyText?: string;
  saveLabel?: string;
  /** Extra controls next to the save button. */
  extra?: React.ReactNode;
  /** Told about unsaved edits (the draft), or null when there are none; lets a page save them with its own button. */
  onDraftChange?: (draft: Rule[] | null) => void;
  testId?: string;
}

/** A list of rules: add, edit, turn on/off, delete, then save. */
export function RulesEditor({
  rules,
  onSave,
  readOnly,
  placeholder,
  emptyText = 'No rules yet.',
  saveLabel = 'Save',
  extra,
  testId,
  onDraftChange,
}: Props) {
  const styles = useStyles2(getStyles);
  const [draft, setDraft] = useState<Rule[]>(rules);
  const [state, setState] = useState<{ saving?: boolean; saved?: boolean; error?: string }>({});
  // Rules that arrive later (loaded, or saved elsewhere) replace the draft unless it has unsaved edits.
  const [shown, setShown] = useState<Rule[]>(rules);
  if (!sameRules(rules, shown)) {
    setShown(rules);
    if (sameRules(draft, shown)) {
      setDraft(rules);
    }
  }
  const dirty = !sameRules(draft, rules);
  useEffect(() => onDraftChange?.(dirty ? draft : null), [dirty, draft, onDraftChange]);

  if (readOnly) {
    const visible = rules.filter((r) => r.text.trim());
    return visible.length ? (
      <ul className={styles.readList} data-testid={testId}>
        {visible.map((r) => (
          <li key={r.id} className={cx(!r.enabled && styles.off)} dir="auto">
            {r.text}
            {!r.enabled && <span className={styles.offTag}> (off)</span>}
          </li>
        ))}
      </ul>
    ) : (
      <Text color="secondary" italic>
        {emptyText}
      </Text>
    );
  }

  const update = (id: string, patch: Partial<Rule>) =>
    setDraft(draft.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const add = () => setDraft([...draft, { id: newRuleId(), text: '', enabled: true }]);
  const save = async () => {
    if (!onSave) {
      return;
    }
    setState({ saving: true });
    try {
      const clean = cleanRules(draft);
      await onSave(clean);
      setDraft(clean);
      setState({ saved: true });
      setTimeout(() => setState((s) => (s.saved ? {} : s)), 2000);
    } catch (e) {
      setState({ error: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <div className={styles.editor} data-testid={testId}>
      {draft.length === 0 && (
        <Text color="secondary" italic>
          {emptyText}
        </Text>
      )}
      {draft.map((r, i) => (
        <div key={r.id} className={cx(styles.rule, !r.enabled && styles.ruleOff)}>
          <Switch
            value={r.enabled}
            onChange={(e) => update(r.id, { enabled: e.currentTarget.checked })}
            aria-label={r.enabled ? 'Turn rule off' : 'Turn rule on'}
          />
          <TextArea
            className={styles.text}
            dir="auto"
            rows={Math.min(6, Math.max(1, Math.ceil(r.text.length / 60) + (r.text.match(/\n/g)?.length ?? 0)))}
            value={r.text}
            placeholder={placeholder}
            autoFocus={!r.text && i === draft.length - 1}
            onChange={(e) => update(r.id, { text: e.currentTarget.value })}
            aria-label={`Rule ${i + 1}`}
          />
          <IconButton
            name="trash-alt"
            tooltip="Delete rule"
            onClick={() => setDraft(draft.filter((x) => x.id !== r.id))}
          />
        </div>
      ))}
      <Stack justifyContent="space-between" alignItems="center" wrap="wrap">
        <Stack alignItems="center">
          <Button size="sm" variant="secondary" icon="plus" onClick={add}>
            Add rule
          </Button>
          {extra}
        </Stack>
        <Stack alignItems="center">
          {state.saved && <Text color="success">Saved</Text>}
          {state.error && <Text color="error">{state.error}</Text>}
          {dirty && (
            <Button size="sm" variant="secondary" fill="text" onClick={() => setDraft(rules)}>
              Discard
            </Button>
          )}
          <Button size="sm" disabled={!dirty || state.saving} onClick={save}>
            {saveLabel}
          </Button>
        </Stack>
      </Stack>
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  editor: css({ display: 'flex', flexDirection: 'column', gap: theme.spacing(1) }),
  rule: css({
    display: 'grid',
    gridTemplateColumns: 'auto 1fr auto',
    gap: theme.spacing(1),
    alignItems: 'start',
    '& > :first-child': { marginTop: 6 },
  }),
  ruleOff: css({ textarea: { color: theme.colors.text.disabled } }),
  text: css({ resize: 'vertical', minHeight: 32 }),
  readList: css({
    margin: 0,
    paddingLeft: theme.spacing(2.5),
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(0.5),
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  off: css({ color: theme.colors.text.disabled }),
  offTag: css({ fontStyle: 'italic' }),
});
