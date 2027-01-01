import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatContext, type ChatContextValue } from '../context/ChatContext';
import type { GroupInfo } from '../types';
import { Avatar } from './Avatar';
import { AvatarSettingsPanel } from './AvatarSettingsPanel';
import { ChatHeader } from './ChatHeader';
import { ConversationSettingsMenu } from './ConversationSettingsMenu';
import { CreateGroupForm } from './CreateGroupModal';
import { EditGroupForm } from './EditGroupModal';
import { GroupCallControls } from './GroupCallControls';
import { GroupCallOverlay } from './GroupCallOverlay';
import { LoginForm } from './LoginForm';
import { MessageActionMenu } from './MessageActionMenu';
import { PanicPinPanel } from './PanicPinPanel';
import { PinBanner } from './PinBanner';
import { PinnedMessagesDialog } from './PinnedMessagesModal';
import { UserList } from './UserList';

function render(element: ReactElement): string {
  return renderToStaticMarkup(element);
}

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

// Minimal context value for the Item 13 group-call overlay: only the
// fields the overlay actually reads (cast once, here).
function callOverlayChat(): ChatContextValue {
  return {
    user: { userId: 'u1', username: 'alice', isGuest: false },
    groupCallMuted: false,
    toggleGroupMute: () => {},
    groupCallCameraOff: false,
    toggleGroupCamera: () => {},
    groupCallSharing: false,
    toggleGroupShare: async () => {},
    groupCallHands: {},
    toggleGroupHand: () => {},
    groupCallSpeakingUserId: null,
    groupCallLocalScreenStream: null,
    groupCallChat: [],
    sendGroupCallChat: async () => true,
    setGroupInputDevice: async () => false,
  } as unknown as ChatContextValue;
}

test('pin banner shows the excerpt and the Unpin button when allowed', () => {
  const html = render(<PinBanner excerpt="Pinned reply excerpt" canUnpin onUnpin={() => {}} />);
  assert.ok(html.includes('Pinned reply excerpt'));
  assert.ok(html.includes('Unpin'));
});

test('pin banner hides Unpin for users who may not pin', () => {
  const html = render(<PinBanner excerpt="Only the excerpt" canUnpin={false} onUnpin={() => {}} />);
  assert.ok(html.includes('Only the excerpt'));
  assert.ok(!html.includes('>Unpin<'), 'no Unpin entry without permission');
});

test('settings menu renders the exact timer option strings', () => {
  const html = render(<ConversationSettingsMenu timerSeconds={0} onSelect={() => {}} />);
  assert.ok(html.includes('Disappearing messages'));
  assert.ok(html.includes('Off'));
  assert.ok(html.includes('24 hours'));
  assert.ok(html.includes('7 days'));
  assert.ok(html.includes('30 days'));
  // Exactly one option is checked: the current value.
  assert.equal(count(html, 'aria-checked="true"'), 1);
});

test('settings menu disables the options for non-admin group members', () => {
  const html = render(
    <ConversationSettingsMenu timerSeconds={86_400} disabled onSelect={() => {}} />,
  );
  // Every preset button is disabled — visible but not changeable (spec C).
  assert.equal(count(html, 'disabled=""'), 4);
  // The current value still shows as checked so members can see it.
  assert.ok(html.includes('aria-checked="true"'));
});

test('privacy mode disables Off and states the default in the menu', () => {
  // Effective timer with privacy mode: unset conversations read as 24 hours.
  const html = render(
    <ConversationSettingsMenu timerSeconds={86_400} privacyOnly onSelect={() => {}} />,
  );
  assert.ok(html.includes('Privacy mode: conversations without a timer disappear after 24 hours.'));
  // Only "Off" is unavailable; the other presets stay selectable.
  assert.equal(count(html, 'disabled=""'), 1);
  assert.ok(html.includes('aria-checked="true"'), '24 hours shows as checked');
  // Without privacy mode nothing changes.
  const plain = render(<ConversationSettingsMenu timerSeconds={0} onSelect={() => {}} />);
  assert.equal(count(plain, 'disabled=""'), 0);
  assert.ok(!plain.includes('Privacy mode:'));
});

test('settings menu shows Edit group only for admins', () => {
  const hidden = render(
    <ConversationSettingsMenu timerSeconds={0} onSelect={() => {}} canEditGroup={false} />,
  );
  assert.ok(!hidden.includes('Edit group'));

  const shown = render(
    <ConversationSettingsMenu
      timerSeconds={0}
      onSelect={() => {}}
      canEditGroup
      onEditGroup={() => {}}
    />,
  );
  assert.ok(shown.includes('Edit group'));
});

test('header renders the group description as the subtitle', () => {
  const html = render(
    <ChatHeader username="Team" subtitle="Sprint planning notes" onLogout={() => {}} />,
  );
  assert.ok(html.includes('Sprint planning notes'));
});

test('header hides the settings affordance without a conversation', () => {
  const html = render(<ChatHeader username={null} onLogout={() => {}} />);
  assert.ok(!html.includes('Conversation settings'));
  assert.ok(!html.includes('Disappearing messages'));
});

test('message action menu offers Pin message on an unpinned message', () => {
  const html = render(
    <MessageActionMenu
      canReply
      canReact
      canEdit={false}
      canDelete={false}
      pinLabel="Pin message"
      onReply={() => {}}
      onReact={() => {}}
      onEdit={() => {}}
      onDelete={() => {}}
      onPin={() => {}}
    />,
  );
  assert.ok(html.includes('Pin message'));
  assert.ok(!html.includes('Unpin message'));
});

test('message action menu offers Unpin message on the pinned message', () => {
  const html = render(
    <MessageActionMenu
      canReply
      canReact
      canEdit={false}
      canDelete={false}
      pinLabel="Unpin message"
      onReply={() => {}}
      onReact={() => {}}
      onEdit={() => {}}
      onDelete={() => {}}
      onPin={() => {}}
    />,
  );
  assert.ok(html.includes('Unpin message'));
  assert.ok(!html.includes('>Pin message<'));
});

test('message action menu shows no pin entry when the user may not pin', () => {
  const html = render(
    <MessageActionMenu
      canReply
      canReact
      canEdit={false}
      canDelete={false}
      pinLabel={null}
      onReply={() => {}}
      onReact={() => {}}
      onEdit={() => {}}
      onDelete={() => {}}
      onPin={() => {}}
    />,
  );
  assert.ok(!html.includes('Pin message'));
  assert.ok(!html.includes('Unpin message'));
});

test('create group form offers both topology cards and defaults to mesh', () => {
  const fakeChat = {
    directory: ['carol'],
    users: [],
    user: { userId: 'u1', username: 'alice', isGuest: false },
    createGroup: () => {},
  } as unknown as ChatContextValue;

  const html = render(
    <ChatContext.Provider value={fakeChat}>
      <CreateGroupForm onClose={() => {}} />
    </ChatContext.Provider>,
  );
  assert.ok(html.includes('Mesh (up to 6)'));
  assert.ok(html.includes('SFU (larger, less private)'));
  assert.ok(
    html.includes(
      'Everyone connects directly to everyone. Strongest privacy — the server never sees your media.',
    ),
  );
  assert.ok(
    html.includes(
      'The server forwards audio and video between participants. Larger calls, but the server can see your media.',
    ),
  );
  // The mesh card is selected by default.
  assert.ok(html.includes('data-topology="mesh"'));
  assert.ok(html.includes('value="mesh"'));
  assert.equal(count(html, 'checked=""'), 1);
});

test('group call header shows Start call when idle', () => {
  const html = render(
    <GroupCallControls state="idle" participantCount={1} onStart={() => {}} onLeave={() => {}} />,
  );
  assert.ok(html.includes('Start call'));
  assert.ok(html.includes('data-key="start-group-call"'));
  assert.ok(!html.includes('Leave call'));
});

test('group call header shows the participant count and Leave while active', () => {
  const html = render(
    <GroupCallControls state="active" participantCount={3} onStart={() => {}} onLeave={() => {}} />,
  );
  assert.ok(html.includes('In call · 3 participants'));
  assert.ok(html.includes('Leave call'));
  assert.ok(html.includes('data-key="leave-group-call"'));
  assert.ok(!html.includes('Start call'));
});

test('group call header reports the joining state', () => {
  const html = render(
    <GroupCallControls
      state="joining"
      participantCount={1}
      onStart={() => {}}
      onLeave={() => {}}
    />,
  );
  assert.ok(html.includes('Joining call…'));
  assert.ok(html.includes('Leave call'));
});

test('SFU group call overlay carries the frozen disclosure copy', () => {
  const html = render(
    <ChatContext.Provider value={callOverlayChat()}>
      <GroupCallOverlay
        groupName="Team"
        state="active"
        topology="sfu"
        peers={[]}
        localStream={null}
        onLeave={() => {}}
      />
    </ChatContext.Provider>,
  );
  assert.ok(html.includes('Team'));
  assert.ok(html.includes('SFU room — this server forwards call media (less private than mesh).'));
});

test('mesh group call overlay does not show the SFU disclosure', () => {
  const html = render(
    <ChatContext.Provider value={callOverlayChat()}>
      <GroupCallOverlay
        groupName="Team"
        state="active"
        topology="mesh"
        peers={[]}
        localStream={null}
        onLeave={() => {}}
      />
    </ChatContext.Provider>,
  );
  assert.ok(!html.includes('less private than mesh'));
});

test('group call overlay exposes the Item 13 control bar, badges and ring', () => {
  const chat = {
    ...callOverlayChat(),
    groupCallHands: { u2: true },
    groupCallSpeakingUserId: 'u2',
    groupCallMuted: true,
  } as ChatContextValue;
  const html = render(
    <ChatContext.Provider value={chat}>
      <GroupCallOverlay
        groupName="Team"
        state="active"
        topology="mesh"
        peers={[{ userId: 'u2', username: 'bob' }]}
        localStream={null}
        onLeave={() => {}}
      />
    </ChatContext.Provider>,
  );
  // Control bar (mute shows its active label, camera/share/hand/chat ride along).
  assert.ok(html.includes('Unmute'));
  assert.ok(html.includes('Camera off'));
  assert.ok(html.includes('Raise hand'));
  assert.ok(html.includes('Chat'));
  // Device pickers (labels come from enumerateDevices at runtime; the
  // placeholder options are static).
  assert.ok(html.includes('Microphone…'));
  assert.ok(html.includes('Camera…'));
  // Peer hand badge + active-speaker ring.
  assert.ok(html.includes('aria-label="bob raised hand"'));
  assert.ok(html.includes('ring-2 ring-emerald-500/90'));
});

test('settings menu exposes the admin topology switch only when wired', () => {
  const hidden = render(<ConversationSettingsMenu timerSeconds={0} onSelect={() => {}} />);
  assert.ok(!hidden.includes('Call topology'));

  const shown = render(
    <ConversationSettingsMenu
      timerSeconds={0}
      onSelect={() => {}}
      topology="sfu"
      onSelectTopology={() => {}}
    />,
  );
  assert.ok(shown.includes('Call topology'));
  assert.ok(shown.includes('Mesh'));
  assert.ok(shown.includes('SFU'));
});

test('create group form carries the optional Description field', () => {
  const fakeChat = {
    directory: ['carol'],
    users: [],
    user: { userId: 'u1', username: 'alice', isGuest: false },
    createGroup: () => {},
  } as unknown as ChatContextValue;

  const html = render(
    <ChatContext.Provider value={fakeChat}>
      <CreateGroupForm onClose={() => {}} />
    </ChatContext.Provider>,
  );
  assert.ok(html.includes('Description'), 'the create form must offer Description');
  // Description is optional: with no name typed and no members picked the
  // Create button is disabled by name/members, never by the empty field.
  assert.ok(html.includes('disabled=""'));
});

test('user list splits Active now from Idle by lastActiveAt', () => {
  const now = Date.now();
  const fakeChat = {
    user: { userId: 'u-alice', username: 'alice', isGuest: false },
    unread: {},
    messages: [],
    directory: ['alice', 'bob', 'carol'],
    displayNameOf: (username: string) => username,
  } as unknown as ChatContextValue;

  const html = render(
    <ChatContext.Provider value={fakeChat}>
      <UserList
        users={[
          {
            userId: 'u-bob',
            username: 'bob',
            socketId: 's1',
            joinedAt: now - 600_000,
            lastActiveAt: now - 5_000,
          },
          {
            userId: 'u-carol',
            username: 'carol',
            socketId: 's2',
            joinedAt: now - 600_000,
            lastActiveAt: now - 120_000,
          },
        ]}
        selectedUser={null}
        onSelectUser={() => {}}
      />
    </ChatContext.Provider>,
  );
  assert.ok(html.includes('Active now'), 'recently active users are grouped');
  assert.ok(html.includes('Idle'), 'stale users fall into Idle');
  const activeIdx = html.indexOf('Active now');
  const bobIdx = html.indexOf('bob');
  const carolIdx = html.indexOf('carol');
  assert.ok(bobIdx > activeIdx, 'bob renders under the Active now header');
  assert.ok(carolIdx > html.indexOf('>Idle<'), 'carol renders under the Idle header');
  // Active dot is emerald; idle dots are zinc.
  assert.ok(html.includes('bg-emerald-400'), 'active dot');
  assert.ok(html.includes('bg-zinc-400'), 'idle dot');
});

test('user list surfaces offline conversation partners under Conversations', () => {
  const now = Date.now();
  const fakeChat = {
    user: { userId: 'u-alice', username: 'alice', isGuest: false },
    unread: {},
    directory: ['alice', 'bob', 'dave'],
    messages: [
      {
        id: 'm1',
        from: 'u-dave',
        fromUsername: 'dave',
        to: 'u-alice',
        toUsername: 'alice',
        plaintext: 'hi',
        body: 'hi',
        reply: null,
        edited: false,
        deleted: false,
        timestamp: now - 60_000,
        isOwn: false,
        decryptionFailed: false,
      },
      {
        id: 'm2',
        from: 'u-bob',
        fromUsername: 'bob',
        to: 'u-alice',
        toUsername: 'alice',
        plaintext: 'yo',
        body: 'yo',
        reply: null,
        edited: false,
        deleted: false,
        timestamp: now - 5_000,
        isOwn: false,
        decryptionFailed: false,
      },
    ],
    displayNameOf: (username: string) => username,
  } as unknown as ChatContextValue;

  const html = render(
    <ChatContext.Provider value={fakeChat}>
      <UserList
        users={[
          {
            userId: 'u-bob',
            username: 'bob',
            socketId: 's1',
            joinedAt: now - 600_000,
            lastActiveAt: now - 5_000,
          },
        ]}
        selectedUser={null}
        onSelectUser={() => {}}
      />
    </ChatContext.Provider>,
  );
  const convIdx = html.indexOf('Conversations');
  assert.ok(convIdx > -1, 'offline partners get their own section');
  assert.ok(html.indexOf('dave') > convIdx, 'dave (offline) renders under Conversations');
  assert.ok(html.indexOf('bob') < convIdx, 'bob is online, listed only under Online');
  assert.ok(html.includes('New message'), 'new-message composer is present');
});

test('pinned messages modal lists each slot with excerpt and Unpin', () => {
  const now = Date.now();
  const fakeChat = {
    user: { userId: 'u-alice', username: 'alice', isGuest: false },
    pins: { 'dm:bob': 'm1', 'group:g1': 'm2' },
    messages: [
      {
        id: 'm1',
        from: 'u-bob',
        fromUsername: 'bob',
        to: 'u-alice',
        toUsername: 'alice',
        plaintext: '{"t":"hello pinned world"}',
        body: 'hello pinned world',
        reply: null,
        edited: false,
        deleted: false,
        timestamp: now,
        isOwn: false,
        decryptionFailed: false,
        media: null,
        poll: null,
      },
    ],
    groupMessages: [
      {
        id: 'm2',
        groupId: 'g1',
        from: 'u-alice',
        fromUsername: 'alice',
        plaintext: '{"t":"group pin"}',
        body: 'group pin',
        reply: null,
        edited: false,
        deleted: false,
        timestamp: now,
        isOwn: true,
        decryptionFailed: false,
        media: null,
        poll: null,
      },
    ],
    groups: [
      {
        groupId: 'g1',
        name: 'Team',
        createdBy: 'u-alice',
        createdAt: now,
        members: [{ userId: 'u-alice', username: 'alice', isAdmin: true }],
      },
    ],
    displayNameOf: (username: string) => username,
    sendPin: () => {},
  } as unknown as ChatContextValue;

  const html = render(
    <ChatContext.Provider value={fakeChat}>
      <PinnedMessagesDialog onClose={() => {}} onSelect={() => {}} />
    </ChatContext.Provider>,
  );
  assert.ok(html.includes('Pinned messages (2)'));
  assert.ok(html.includes('hello pinned world'), 'DM pin excerpt');
  assert.ok(html.includes('group pin'), 'group pin excerpt');
  assert.ok(html.includes('Team'), 'group label');
  assert.equal(count(html, '>Unpin<'), 2, 'both slots are unpinnable by the admin');
});

test('pinned messages modal shows the empty state when nothing is pinned', () => {
  const fakeChat = {
    user: { userId: 'u-alice', username: 'alice', isGuest: false },
    pins: {},
    messages: [],
    groupMessages: [],
    groups: [],
    displayNameOf: (username: string) => username,
    sendPin: () => {},
  } as unknown as ChatContextValue;

  const html = render(
    <ChatContext.Provider value={fakeChat}>
      <PinnedMessagesDialog onClose={() => {}} onSelect={() => {}} />
    </ChatContext.Provider>,
  );
  assert.ok(html.includes('No pinned messages yet.'));
});

// ── E2EE avatars (item 10.1) ───────────────────────────────────────────

test('avatar falls back to the display-name letter without an image', () => {
  const fakeChat = {
    mediaToken: null,
    displayNameOf: (username: string) => (username === 'alice' ? 'Alice Smith' : username),
  } as unknown as ChatContextValue;

  const html = render(
    <ChatContext.Provider value={fakeChat}>
      <Avatar username="alice" size={28} />
    </ChatContext.Provider>,
  );
  assert.ok(html.includes('rounded-full'));
  assert.ok(html.includes('>A<'));
  assert.ok(!html.includes('<img'));

  const empty = render(
    <ChatContext.Provider value={fakeChat}>
      <Avatar username={null} />
    </ChatContext.Provider>,
  );
  assert.ok(empty.includes('>?</'));
});

test('header shows the peer avatar letter placeholder for DMs', () => {
  const fakeChat = {
    mediaToken: null,
    displayNameOf: (username: string) => username,
  } as unknown as ChatContextValue;

  const html = render(
    <ChatContext.Provider value={fakeChat}>
      <ChatHeader username="alice" avatarUsername="alice" onLogout={() => {}} />
    </ChatContext.Provider>,
  );
  assert.ok(html.includes('>A<'));

  const without = render(<ChatHeader username="Team" onLogout={() => {}} />);
  assert.ok(!without.includes('rounded-full'));
});

test('settings account tab offers the avatar control with the privacy disclosure', () => {
  const fakeChat = {
    user: { userId: 'u-alice', username: 'alice', isGuest: false },
    setAvatar: async () => {},
    removeAvatar: async () => {},
    displayNameOf: (username: string) => username,
    mediaToken: null,
  } as unknown as ChatContextValue;

  const html = render(
    <ChatContext.Provider value={fakeChat}>
      <AvatarSettingsPanel />
    </ChatContext.Provider>,
  );
  assert.ok(html.includes('Avatar'));
  assert.ok(html.includes('Choose photo'));
  assert.ok(html.includes('Remove avatar'));
  assert.ok(html.includes('encrypted on your device before upload'));
  // No avatar set yet: Remove is disabled and the preview is the letter.
  assert.ok(html.includes('disabled=""'));
  assert.ok(html.includes('>A<'));
});

// ── Item 12: capability-gated entries ──

test('settings menu offers Invites only when the caller may manage invites', () => {
  const withInvites = render(
    <ConversationSettingsMenu timerSeconds={0} onSelect={() => {}} onOpenInvites={() => {}} />,
  );
  assert.ok(withInvites.includes('Invites'));

  const without = render(<ConversationSettingsMenu timerSeconds={0} onSelect={() => {}} />);
  assert.ok(!without.includes('Invites'));
});

test('message action menu shows Report only when reporting is wired', () => {
  const base = {
    canReply: true,
    canReact: true,
    canEdit: false,
    canDelete: false,
    canRedact: false,
    pinLabel: null,
    isStarred: false,
    hasThread: false,
    onReply: () => {},
    onReact: () => {},
    onEdit: () => {},
    onDelete: () => {},
    onRedact: () => {},
    onPin: () => {},
    onStar: () => {},
    onViewThread: () => {},
  } as const;

  const reported = render(<MessageActionMenu {...base} onReport={() => {}} />);
  assert.ok(reported.includes('Report'));

  const own = render(<MessageActionMenu {...base} />);
  assert.ok(!own.includes('Report'));
});

// ── Item 15.2: self-destruct UI ──

const SD_GROUP: GroupInfo = {
  groupId: 'grp-1',
  name: 'Doomed',
  description: '',
  disappearing: 0,
  persistent: false,
  topology: 'mesh',
  announceOnly: false,
  members: [{ userId: 'u1', username: 'alice', isAdmin: true, role: 'owner' }],
  createdBy: 'alice',
  createdAt: 1,
};

test('header chip shows the self-destruct countdown with an accessible title', () => {
  const html = render(
    <ChatHeader
      username="Doomed"
      onLogout={() => {}}
      selfDestruct={{ destroyAt: Date.now() + 86_400_000, idleDays: null }}
    />,
  );
  assert.ok(html.includes('🔥'));
  assert.ok(html.includes('Room will self-destruct in'));
});

test('header chip falls back to the idle window and hides with no rules', () => {
  const idle = render(
    <ChatHeader
      username="Doomed"
      onLogout={() => {}}
      selfDestruct={{ destroyAt: null, idleDays: 7 }}
    />,
  );
  assert.ok(idle.includes('🔥 idle 7d'));
  assert.ok(idle.includes('Room will self-destruct after 7 idle days'));

  const off = render(<ChatHeader username="Team" onLogout={() => {}} />);
  assert.ok(!off.includes('Room will self-destruct'));
  assert.ok(!off.includes('🔥'), 'no chip without rules');
});

test('edit form gates the self-destruct section on the moderator flag', () => {
  const admin = render(<EditGroupForm group={SD_GROUP} onSave={() => {}} onClose={() => {}} />);
  assert.ok(!admin.includes('data-testid="self-destruct-section"'));
  assert.ok(admin.includes('Save'), 'admins keep the details editor');

  const moderator = render(
    <EditGroupForm
      group={SD_GROUP}
      onSave={() => {}}
      onClose={() => {}}
      canEditDetails={false}
      canSetSelfDestruct
      onApplySelfDestruct={() => {}}
    />,
  );
  assert.ok(moderator.includes('data-testid="self-destruct-section"'));
  assert.ok(moderator.includes('Destroy on date'));
  assert.ok(moderator.includes('Destroy after idle days'));
  assert.ok(moderator.includes('Apply self-destruct'));
  assert.ok(!moderator.includes('edit-group-name'), 'moderators cannot edit details');
  assert.ok(!moderator.includes('Save'), 'and cannot save them');
});

test('apply stays disabled while the prefilled deadline is in the past', () => {
  const past = render(
    <EditGroupForm
      group={{ ...SD_GROUP, destroyAt: Date.now() - 60_000 }}
      onSave={() => {}}
      onClose={() => {}}
      canSetSelfDestruct
      onApplySelfDestruct={() => {}}
    />,
  );
  const applyAt = past.indexOf('Apply self-destruct');
  assert.ok(applyAt > 0);
  const openTag = past.lastIndexOf('<button', applyAt);
  assert.ok(
    past.slice(openTag, applyAt).includes('disabled=""'),
    'a past deadline must not be re-applied',
  );

  const future = render(
    <EditGroupForm
      group={{ ...SD_GROUP, destroyAt: Date.now() + 3_600_000 }}
      onSave={() => {}}
      onClose={() => {}}
      canSetSelfDestruct
      onApplySelfDestruct={() => {}}
    />,
  );
  const futureAt = future.indexOf('Apply self-destruct');
  const futureOpen = future.lastIndexOf('<button', futureAt);
  assert.ok(
    !future.slice(futureOpen, futureAt).includes('disabled=""'),
    'a valid future deadline applies',
  );
});

// ── Item 15.3: panic (duress) PIN surface ─────────────────────────────

test('login form carries the fields the duress gate consumes', () => {
  const html = render(
    <ChatContext.Provider
      value={{ login: () => {}, logout: () => {}, error: null } as unknown as ChatContextValue}
    >
      <LoginForm />
    </ChatContext.Provider>,
  );
  assert.ok(html.includes('id="login-password"'), 'password field stays');
  assert.ok(html.includes('id="login-pin"'), 'PIN field doubles as the duress input');
  assert.ok(html.includes('Sign In'), 'ordinary sign-in path unchanged');
});

test('panic panel explains the local-only wipe and arms without a server round-trip', () => {
  const html = render(<PanicPinPanel />);
  assert.ok(html.includes('Panic PIN (this device)'));
  assert.ok(html.includes('the server is never told'));
  assert.ok(html.includes('fresh-install look'));
  assert.ok(html.includes('Arm'), 'arming entry point present when disarmed');
});
