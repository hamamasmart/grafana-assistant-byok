import React, { useEffect, useState } from 'react';
import { css } from '@emotion/css';
import { AppPluginMeta, GrafanaTheme2, PluginConfigPageProps, PluginMeta } from '@grafana/data';
import { getBackendSrv } from '@grafana/runtime';
import {
  Alert,
  Button,
  Field,
  FieldSet,
  IconButton,
  Input,
  InlineSwitch,
  SecretInput,
  Select,
  Stack,
  Text,
  useStyles2,
} from '@grafana/ui';
import { PLUGIN_ID } from '../../constants';
import { Rule, parseRules } from '../../assistant/rules';
import { formatTokens, parseTokens } from '../../assistant/budget';
import { RulesEditor } from '../rules/RulesEditor';
import { saveOrgRules } from '../chat/SettingsPanel';

interface ModelRow {
  id: string;
  label: string;
  reasoning: boolean;
  vision?: boolean;
  /** Context window in tokens; unset = detected from the provider. */
  contextLength?: number;
  /** Context size users start with; unset = min(window, 128k). */
  defaultContext?: number;
}

/** A token count input ("128k", "1M"); empty = automatic. */
function TokenInput({
  value,
  onChange,
  placeholder,
}: {
  value?: number;
  onChange: (v: number | undefined) => void;
  placeholder?: string;
}) {
  const [text, setText] = useState(value ? formatTokens(value) : '');
  const [invalid, setInvalid] = useState(false);
  return (
    <Input
      value={text}
      invalid={invalid}
      placeholder={placeholder}
      onChange={(e) => setText(e.currentTarget.value)}
      onBlur={() => {
        if (!text.trim()) {
          setInvalid(false);
          onChange(undefined);
          return;
        }
        const n = parseTokens(text);
        setInvalid(!(n > 0));
        if (n > 0) {
          onChange(n);
          setText(formatTokens(n));
        }
      }}
    />
  );
}

interface JsonData {
  providerUrl?: string;
  models?: ModelRow[];
  defaultModel?: string;
  defaultEffort?: string;
  orgRules?: unknown;
}

export type AppConfigProps = PluginConfigPageProps<AppPluginMeta<JsonData>>;

const EFFORTS = ['none', 'low', 'medium', 'high'].map((e) => ({ label: e, value: e }));

/** Admin configuration: provider key, allowed models, defaults, org rules. */
export default function AppConfig({ plugin }: AppConfigProps) {
  const styles = useStyles2(getStyles);
  const { enabled, pinned, jsonData, secureJsonFields } = plugin.meta;
  const [providerUrl, setProviderUrl] = useState(jsonData?.providerUrl ?? 'https://openrouter.ai/api/v1');
  const [apiKey, setApiKey] = useState('');
  const [keySet, setKeySet] = useState(Boolean(secureJsonFields?.apiKey));
  const [models, setModels] = useState<ModelRow[]>(
    jsonData?.models?.length
      ? jsonData.models
      : [{ id: 'deepseek/deepseek-v4.1-flash-1214', label: 'DeepSeek V4.1 Flash', reasoning: true, vision: true }]
  );
  const [defaultModel, setDefaultModel] = useState(jsonData?.defaultModel ?? models[0]?.id);
  const [defaultEffort, setDefaultEffort] = useState(jsonData?.defaultEffort ?? 'low');
  const [orgRules, setOrgRules] = useState<Rule[]>(parseRules(jsonData?.orgRules));
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  // Context windows detected from the provider, shown as placeholders.
  const [detected, setDetected] = useState<Record<string, { contextLength?: number; defaultContext?: number }>>({});
  useEffect(() => {
    getBackendSrv()
      .get(`/api/plugins/${PLUGIN_ID}/resources/config`, undefined, undefined, { showErrorAlert: false })
      .then((c: { models?: Array<{ id: string; contextLength?: number; defaultContext?: number }> }) =>
        setDetected(Object.fromEntries((c.models ?? []).map((m) => [m.id, m])))
      )
      .catch(() => {});
  }, []);

  const updateModel = (i: number, patch: Partial<ModelRow>) =>
    setModels(models.map((m, j) => (i === j ? { ...m, ...patch } : m)));

  const save = async () => {
    setStatus(null);
    const clean = models
      .filter((m) => m.id.trim())
      .map((m) => ({ ...m, id: m.id.trim(), label: m.label.trim() || m.id.trim() }));
    if (clean.length === 0) {
      setStatus({ ok: false, text: 'Add at least one model.' });
      return;
    }
    try {
      // Merge into the stored settings so rules saved separately are kept.
      const current = await getBackendSrv().get(`/api/plugins/${PLUGIN_ID}/settings`);
      await getBackendSrv().post(`/api/plugins/${PLUGIN_ID}/settings`, {
        enabled: current.enabled ?? enabled ?? true,
        pinned: current.pinned ?? pinned ?? true,
        jsonData: {
          ...(current.jsonData ?? jsonData ?? {}),
          providerUrl: providerUrl.trim(),
          models: clean,
          defaultModel: clean.some((m) => m.id === defaultModel) ? defaultModel : clean[0].id,
          defaultEffort,
        },
        ...(apiKey ? { secureJsonData: { apiKey } } : {}),
      });
      if (apiKey) {
        setKeySet(true);
        setApiKey('');
      }
      setStatus({ ok: true, text: 'Saved. Open conversations pick up the changes after a page reload.' });
    } catch (e) {
      setStatus({ ok: false, text: e instanceof Error ? e.message : 'Saving failed' });
    }
  };

  return (
    <div className={styles.page}>
      <FieldSet label="Model provider">
        <Text color="secondary">
          Any OpenAI-compatible API. OpenRouter gives access to many models with one key; the key is stored encrypted
          and never sent to browsers.
        </Text>
        <Field label="API URL" className={styles.field}>
          <Input
            value={providerUrl}
            onChange={(e) => setProviderUrl(e.currentTarget.value)}
            placeholder="https://openrouter.ai/api/v1"
          />
        </Field>
        <Field label="API key" className={styles.field}>
          <SecretInput
            isConfigured={keySet}
            value={apiKey}
            onChange={(e) => setApiKey(e.currentTarget.value)}
            onReset={() => setKeySet(false)}
            placeholder="sk-or-…"
          />
        </Field>
      </FieldSet>

      <FieldSet label="Models users can pick">
        <div className={styles.models}>
          {models.map((m, i) => (
            <div key={i} className={styles.modelCard}>
              <div className={styles.modelMain}>
                <Field label="Model ID" className={styles.grow2}>
                  <Input
                    value={m.id}
                    onChange={(e) => updateModel(i, { id: e.currentTarget.value })}
                    placeholder="provider/model"
                  />
                </Field>
                <Field label="Label" className={styles.grow1}>
                  <Input
                    value={m.label}
                    onChange={(e) => updateModel(i, { label: e.currentTarget.value })}
                    placeholder="Shown in the picker"
                  />
                </Field>
                <IconButton
                  className={styles.remove}
                  name="trash-alt"
                  tooltip="Remove model"
                  onClick={() => setModels(models.filter((_, j) => j !== i))}
                />
              </div>
              <div className={styles.modelMain}>
                <Field label="Context window" description="Empty: from the provider" className={styles.small}>
                  <TokenInput
                    value={m.contextLength}
                    onChange={(v) => updateModel(i, { contextLength: v })}
                    placeholder={
                      detected[m.id]?.contextLength ? `auto (${formatTokens(detected[m.id].contextLength!)})` : 'auto'
                    }
                  />
                </Field>
                <Field label="Default context" description="Users can pick another" className={styles.small}>
                  <TokenInput
                    value={m.defaultContext}
                    onChange={(v) => updateModel(i, { defaultContext: v })}
                    placeholder={
                      detected[m.id]?.defaultContext ? `auto (${formatTokens(detected[m.id].defaultContext!)})` : 'auto'
                    }
                  />
                </Field>
                <Field label="Reasoning" description="Effort picker">
                  <InlineSwitch
                    value={m.reasoning}
                    onChange={(e) => updateModel(i, { reasoning: e.currentTarget.checked })}
                    aria-label="Reasoning"
                  />
                </Field>
                <Field label="Images" description="Screenshot tool">
                  <InlineSwitch
                    value={Boolean(m.vision)}
                    onChange={(e) => updateModel(i, { vision: e.currentTarget.checked })}
                    aria-label="Accepts images"
                  />
                </Field>
              </div>
            </div>
          ))}
          <div>
            <Button
              size="sm"
              variant="secondary"
              icon="plus"
              onClick={() => setModels([...models, { id: '', label: '', reasoning: false, vision: false }])}
            >
              Add model
            </Button>
          </div>
        </div>
        <Stack gap={2}>
          <Field label="Default model">
            <Select
              width={36}
              options={models.filter((m) => m.id).map((m) => ({ label: m.label || m.id, value: m.id }))}
              value={defaultModel}
              onChange={(v) => setDefaultModel(v.value!)}
            />
          </Field>
          <Field label="Default reasoning effort">
            <Select width={20} options={EFFORTS} value={defaultEffort} onChange={(v) => setDefaultEffort(v.value!)} />
          </Field>
        </Stack>
      </FieldSet>

      <FieldSet label="Organization rules">
        <Text color="secondary">
          Instructions added to every conversation, for every user; users can’t remove them. Describe your data and
          conventions here (which data source holds what, units, naming).
        </Text>
        <div className={styles.field}>
          <RulesEditor
            rules={orgRules}
            onSave={async (rules) => {
              await saveOrgRules(rules);
              setOrgRules(rules);
            }}
            placeholder="e.g. Sensor data is in the “Prod Postgres” data source"
            emptyText="No organization rules."
            saveLabel="Save rules"
          />
        </div>
      </FieldSet>

      {status && (
        <Alert title={status.ok ? 'Saved' : 'Couldn’t save'} severity={status.ok ? 'success' : 'error'}>
          {status.text}
        </Alert>
      )}
      <div>
        <Button onClick={save}>Save settings</Button>
      </div>
    </div>
  );
}

export type { PluginMeta };

const getStyles = (theme: GrafanaTheme2) => ({
  page: css({ display: 'flex', flexDirection: 'column', gap: theme.spacing(2), maxWidth: 900 }),
  field: css({ marginTop: theme.spacing(1) }),
  models: css({ display: 'flex', flexDirection: 'column', gap: theme.spacing(1), marginBottom: theme.spacing(2) }),
  modelCard: css({
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(1),
    padding: theme.spacing(1.5, 2, 0.5),
    border: `1px solid ${theme.colors.border.weak}`,
    borderRadius: theme.shape.radius.default,
  }),
  modelMain: css({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    columnGap: theme.spacing(2),
    '& > div': { marginBottom: theme.spacing(1) },
  }),
  grow2: css({ flex: '2 1 240px' }),
  grow1: css({ flex: '1 1 160px' }),
  small: css({ flex: '0 1 170px' }),
  remove: css({ marginTop: theme.spacing(3.5) }),
});
