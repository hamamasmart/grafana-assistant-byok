import React, { useEffect, useState } from 'react';
import { css } from '@emotion/css';
import { AppPluginMeta, GrafanaTheme2, PluginConfigPageProps, PluginMeta } from '@grafana/data';
import { getBackendSrv } from '@grafana/runtime';
import {
  Alert,
  Button,
  Combobox,
  Field,
  FieldSet,
  IconButton,
  Input,
  InlineSwitch,
  SecretInput,
  Stack,
  Text,
  useStyles2,
} from '@grafana/ui';
import { PLUGIN_ID } from '../../constants';
import { Rule, cleanRules, parseRules } from '../../assistant/rules';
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

/** A model the provider offers (from /provider/check). */
interface ProviderModel {
  id: string;
  name?: string;
  contextLength?: number;
  vision: boolean;
  reasoning: boolean;
  promptPrice?: string;
  completionPrice?: string;
}

interface CheckResult {
  models?: ProviderModel[];
  modelsError?: string;
  modelOk?: boolean;
  modelError?: string;
}

function checkProvider(body: { url?: string; apiKey?: string; model?: string }): Promise<CheckResult> {
  return getBackendSrv().post(`/api/plugins/${PLUGIN_ID}/resources/provider/check`, body, { showErrorAlert: false });
}

/** "DeepSeek V4 · 1M context · $0.035 in / $0.22 out per M tokens · images" */
function describeModel(m: ProviderModel): string {
  return [
    m.name,
    m.contextLength ? `${formatTokens(m.contextLength)} context` : '',
    m.promptPrice && m.completionPrice ? `$${m.promptPrice} in / $${m.completionPrice} out per M tokens` : '',
    m.vision ? 'images' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Placeholder of an automatic token count: "auto (128k)". */
function autoText(tokens?: number): string {
  return tokens && Number.isFinite(tokens) ? `auto (${formatTokens(tokens)})` : 'auto';
}

function errorText(e: unknown): string {
  const data = (e as { data?: { error?: string; message?: string } })?.data;
  return data?.error ?? data?.message ?? (e instanceof Error ? e.message : String(e));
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
  const [orgDraft, setOrgDraft] = useState<Rule[] | null>(null);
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

  // The provider's models: suggestions for model IDs, and their capabilities.
  const [offered, setOffered] = useState<ProviderModel[]>([]);
  const [check, setCheck] = useState<{ ok: boolean; text: string } | null>(null);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    checkProvider({})
      .then((r) => setOffered(r.models ?? []))
      .catch(() => {});
  }, []);
  const offeredById = new Map(offered.map((m) => [m.id, m]));

  const testConnection = async () => {
    setChecking(true);
    setCheck(null);
    const model = models.find((m) => m.id === defaultModel)?.id ?? models.find((m) => m.id.trim())?.id;
    try {
      const r = await checkProvider({ url: providerUrl, apiKey: apiKey || undefined, model });
      if (r.models) {
        setOffered(r.models);
      }
      const problems = [r.modelsError, r.modelError && `${model}: ${r.modelError}`].filter(Boolean);
      setCheck(
        problems.length
          ? { ok: false, text: problems.join('\n') }
          : {
              ok: true,
              text: `The provider offers ${r.models?.length ?? 0} models${model ? `, and ${model} answered` : ''}.`,
            }
      );
    } catch (e) {
      setCheck({ ok: false, text: errorText(e) });
    } finally {
      setChecking(false);
    }
  };

  const updateModel = (i: number, patch: Partial<ModelRow>) =>
    setModels(models.map((m, j) => (i === j ? { ...m, ...patch } : m)));

  /** A new model ID: fill in what the provider says about it. */
  const changeModelId = (i: number, id: string) => {
    const known = offeredById.get(id.trim());
    const row = models[i];
    updateModel(
      i,
      known
        ? {
            id,
            label: row.label && row.label !== row.id ? row.label : (known.name ?? id),
            reasoning: known.reasoning,
            vision: known.vision,
          }
        : { id }
    );
  };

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
          // Rules edited but not saved with their own button are saved too.
          ...(orgDraft ? { orgRules: cleanRules(orgDraft) } : {}),
        },
        ...(apiKey ? { secureJsonData: { apiKey } } : {}),
      });
      if (apiKey) {
        setKeySet(true);
        setApiKey('');
      }
      if (orgDraft) {
        setOrgRules(cleanRules(orgDraft));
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
        <Stack direction="column" gap={1}>
          <div>
            <Button
              variant="secondary"
              icon={checking ? 'spinner' : 'heart-rate'}
              disabled={checking}
              onClick={testConnection}
            >
              Test connection
            </Button>
          </div>
          {check && (
            <Alert
              title={check.ok ? 'The provider works' : 'The provider check failed'}
              severity={check.ok ? 'success' : 'error'}
              onRemove={() => setCheck(null)}
            >
              <div className={styles.preLine}>{check.text}</div>
            </Alert>
          )}
        </Stack>
      </FieldSet>

      <FieldSet label="Models users can pick">
        <div className={styles.models}>
          {models.map((m, i) => (
            <div key={i} className={styles.modelCard}>
              <div className={styles.modelMain}>
                <Field label="Model ID" className={styles.grow2}>
                  <>
                    <Input
                      value={m.id}
                      list={offered.length ? 'provider-models' : undefined}
                      onChange={(e) => changeModelId(i, e.currentTarget.value)}
                      placeholder="provider/model"
                    />
                    {offeredById.has(m.id.trim()) ? (
                      <div className={styles.hint}>{describeModel(offeredById.get(m.id.trim())!)}</div>
                    ) : (
                      m.id.trim() &&
                      offered.length > 0 && (
                        <div className={styles.hint}>
                          <Text color="warning" variant="bodySmall">
                            Not in the provider’s model list
                          </Text>
                        </div>
                      )
                    )}
                  </>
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
                    placeholder={autoText(detected[m.id]?.contextLength ?? offeredById.get(m.id.trim())?.contextLength)}
                  />
                </Field>
                <Field label="Default context" description="Users can pick another" className={styles.small}>
                  <TokenInput
                    value={m.defaultContext}
                    onChange={(v) => updateModel(i, { defaultContext: v })}
                    placeholder={autoText(
                      detected[m.id]?.defaultContext ??
                        (offeredById.get(m.id.trim())?.contextLength
                          ? Math.min(offeredById.get(m.id.trim())!.contextLength!, 128000)
                          : undefined)
                    )}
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
          <datalist id="provider-models">
            {offered.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </datalist>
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
            <Combobox
              width={36}
              options={models.filter((m) => m.id).map((m) => ({ label: m.label || m.id, value: m.id }))}
              value={defaultModel}
              onChange={(v) => setDefaultModel(v.value)}
            />
          </Field>
          <Field label="Default reasoning effort">
            <Combobox width={20} options={EFFORTS} value={defaultEffort} onChange={(v) => setDefaultEffort(v.value)} />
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
            onDraftChange={setOrgDraft}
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
  hint: css({
    marginTop: theme.spacing(0.5),
    fontSize: theme.typography.bodySmall.fontSize,
    color: theme.colors.text.secondary,
  }),
  preLine: css({ whiteSpace: 'pre-line', wordBreak: 'break-word' }),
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
