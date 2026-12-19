import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { getBackendSrv } from '@grafana/runtime';
import { LinkButton, Text, useStyles2 } from '@grafana/ui';
import { PLUGIN_ID } from '../../constants';
import { Rule } from '../../assistant/rules';
import { RulesEditor } from '../rules/RulesEditor';

interface Props {
  userRules: Rule[];
  onSaveUserRules: (rules: Rule[]) => Promise<void>;
  orgRules: Rule[];
  isAdmin: boolean;
  /** Called after an admin saved org rules (so config is reloaded). */
  onOrgRulesSaved: () => void;
}

/** Saves org rules into the plugin's jsonData, keeping the other settings (admin only; Grafana enforces it). */
export async function saveOrgRules(rules: Rule[]) {
  const current = await getBackendSrv().get(`/api/plugins/${PLUGIN_ID}/settings`);
  await getBackendSrv().post(`/api/plugins/${PLUGIN_ID}/settings`, {
    enabled: current.enabled,
    pinned: current.pinned,
    jsonData: { ...(current.jsonData ?? {}), orgRules: rules },
  });
}

export function SettingsPanel({ userRules, onSaveUserRules, orgRules, isAdmin, onOrgRulesSaved }: Props) {
  const styles = useStyles2(getStyles);
  return (
    <div className={styles.panel}>
      <section className={styles.section}>
        <Text element="h4">Your rules</Text>
        <Text color="secondary" variant="bodySmall">
          Instructions the assistant follows in all your conversations, e.g. “Answer in English”, “Use Celsius”, “Prefer
          time series panels”. Only you see them; turn one off to pause it.
        </Text>
        <RulesEditor
          rules={userRules}
          onSave={onSaveUserRules}
          placeholder="e.g. Always show temperatures in °C"
          emptyText="No personal rules yet."
          saveLabel="Save my rules"
          testId="user-rules"
        />
      </section>

      <section className={styles.section}>
        <Text element="h4">Organization rules</Text>
        <Text color="secondary" variant="bodySmall">
          {isAdmin
            ? 'Set by admins and applied to everyone’s conversations; users can’t turn them off.'
            : 'Set by your Grafana admins and applied to all conversations.'}
        </Text>
        <RulesEditor
          rules={orgRules}
          readOnly={!isAdmin}
          onSave={async (rules) => {
            await saveOrgRules(rules);
            onOrgRulesSaved();
          }}
          placeholder="e.g. Sensor data is in the “Prod Postgres” data source"
          emptyText="No organization rules."
          saveLabel="Save organization rules"
          testId="org-rules"
          extra={
            isAdmin && (
              <LinkButton
                size="sm"
                variant="secondary"
                fill="text"
                icon="cog"
                href={`/plugins/${PLUGIN_ID}?page=configuration`}
              >
                Models and provider key
              </LinkButton>
            )
          }
        />
      </section>
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  panel: css({ display: 'flex', flexDirection: 'column', gap: theme.spacing(3) }),
  section: css({ display: 'flex', flexDirection: 'column', gap: theme.spacing(1) }),
});
