import React from 'react';
import { PluginPage } from '@grafana/runtime';
import { ChatView } from '../components/chat/ChatView';
import { DISPLAY_NAME } from '../constants';

// Grafana leaves this plugin ID out of its navigation (the Assistant opens from
// the top bar), so without its own entry the page would be titled "Home".
const pageNav = { text: DISPLAY_NAME, icon: 'ai-sparkle' as const };

export default function ChatPage() {
  return (
    <PluginPage pageNav={pageNav}>
      <ChatView variant="page" />
    </PluginPage>
  );
}
