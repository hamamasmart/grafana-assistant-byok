// Components Grafana core embeds by ID:
//  - grafana-assistant-app/standalone-prompt/v1 (dashboard landing prompt)
//  - grafana-assistant-app/grot-topic/v1 (Grafana Cloud "grots"; not available here)

import React, { ReactNode, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { openAssistant } from '@grafana/assistant';
import { Alert, useStyles2 } from '@grafana/ui';
import { Composer, Option } from '../components/chat/Composer';
import { ChatContextItem, chipOf } from './contextItems';

export interface StandalonePromptProps {
  /** `mode` is the mode picked in the prompt (an extra argument; Grafana core ignores it). */
  onSubmit: (prompt: string, contextItems: ChatContextItem[], mode: string) => void | Promise<void>;
  placeholder?: string;
  hideModeSelector?: boolean;
  mode?: string;
  className?: string;
  hostContextItems?: ChatContextItem[];
  onHostContextItemRemove?: (id: string) => void;
  renderHostActions?: () => ReactNode;
  focusRequest?: number;
}

const MODES: Option[] = [
  { value: 'dashboarding', label: 'Dashboarding' },
  { value: 'assistant', label: 'Assistant' },
  { value: 'investigation', label: 'Investigation' },
];

export function StandalonePrompt(props: StandalonePromptProps) {
  const [value, setValue] = useState('');
  const [chosenMode, setMode] = useState<string | undefined>(undefined);
  const mode = chosenMode ?? props.mode ?? 'dashboarding';
  const [busy, setBusy] = useState(false);
  const items = props.hostContextItems ?? [];
  const submit = async () => {
    const prompt = value.trim();
    if (!prompt) {
      return;
    }
    setBusy(true);
    try {
      // A rejected promise keeps the text (core contract).
      await props.onSubmit(prompt, items, mode);
      setValue('');
    } catch {
      // keep the prompt
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={props.className}>
      <Composer
        value={value}
        onChange={setValue}
        onSend={submit}
        busy={busy}
        disabled={false}
        chips={items.map((i) => {
          const c = chipOf(i);
          return {
            ...c,
            onRemove: props.onHostContextItemRemove ? () => props.onHostContextItemRemove!(c.id) : undefined,
          };
        })}
        modes={props.hideModeSelector ? undefined : MODES}
        mode={mode}
        onModeChange={setMode}
        placeholder={props.placeholder ?? 'Describe the dashboard you want…'}
        focusRequest={props.focusRequest}
        extraActions={props.renderHostActions?.()}
        footnote={false}
      />
    </div>
  );
}

/**
 * The prompt on Grafana's home page (extension point grafana/homepage/assistant/v1,
 * which Grafana fills only from the grafana-assistant-app plugin ID). Sends the
 * question to the side chat.
 */
export function HomePrompt() {
  const styles = useStyles2(getHomeStyles);
  return (
    <StandalonePrompt
      className={styles.home}
      mode="assistant"
      placeholder="Ask anything about your dashboards, alerts and data…"
      onSubmit={(prompt, _items, mode) => openAssistant({ origin: 'grafana/homepage', prompt, mode, autoSend: true })}
    />
  );
}

const getHomeStyles = (theme: GrafanaTheme2) => ({
  home: css({ width: '100%', marginBottom: theme.spacing(1) }),
});

export function GrotTopic(_props: { grotId?: string; topic?: number }) {
  return (
    <Alert severity="info" title="Not available in this Grafana">
      Grot topics are a Grafana Cloud Assistant feature. This Grafana runs a self-hosted assistant without it.
    </Alert>
  );
}
