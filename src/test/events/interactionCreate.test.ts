import {afterEach, expect, mock, spyOn, test} from 'bun:test';
import {ApplicationCommandType, ChatInputCommandInteraction, Client, InteractionType, type MessagePayload, PermissionsBitField, SlashCommandBuilder} from 'discord.js';
import {RESTJSONErrorCodes} from 'discord-api-types/v10';
import {command as infoCommand} from '@/commands/info';
import {event} from '@/events/interactionCreate';
import {safeDeferReply, safeReply} from '@/shared/discord/interactions/safeReply';

afterEach(() => mock.restore());
let counter = 0;

test.each(['owner', 'permissions'])('acknowledges a command before a slow %s lookup can expire its token', async lookup => {
  const client = Object.assign(new Client({intents: []}), {
    logger: {warn: mock(), error: mock(), debug: mock()},
    config: {IS_DEV_MODE: false},
    services: {cooldownManager: {checkCooldown: () => ({onCooldown: false})}},
    commands: new Map(),
  });
  let expired = false;
  const interaction: ChatInputCommandInteraction = Object.assign(Object.create(ChatInputCommandInteraction.prototype), {
    id: `preflight-${++counter}`,
    client,
    commandName: 'test',
    commandType: ApplicationCommandType.ChatInput,
    type: InteractionType.ApplicationCommand,
    guildId: 'guild',
    user: {id: 'user'},
    memberPermissions: new PermissionsBitField(),
    applicationId: 'application',
    token: 'test-token',
    deferred: false,
    replied: false,
    ephemeral: null,
    webhook: {client, editMessage: mock(async () => ({id: 'response'}))},
  });
  Object.defineProperties(interaction, {
    guild: {
      value: {
        id: 'guild',
        members: {
          fetch: async () => {
            expired = !interaction.deferred;
            return {permissions: new PermissionsBitField(PermissionsBitField.All)};
          },
        },
      },
    },
    channel: {value: {isSendable: () => true}},
  });
  Object.assign(client, {
    user: {id: 'bot'},
    application: {
      owner: null,
      fetch: async () => {
        if (lookup === 'owner') expired = !interaction.deferred;
      },
    },
  });
  const post = spyOn(client.rest, 'post').mockImplementation(async () => {
    if (expired) throw Object.assign(new Error('Unknown interaction'), {code: RESTJSONErrorCodes.UnknownInteraction});
    return {};
  });
  const execute = mock(async (current: ChatInputCommandInteraction) => {
    if (!(await safeDeferReply(current))) return;
    await safeReply(current, {content: '완료'});
  });
  client.commands.set('test', {data: new SlashCommandBuilder().setName('test').setDescription('test'), permissions: lookup === 'permissions' ? [PermissionsBitField.Flags.Speak] : undefined, execute});

  await event.execute(interaction);

  expect(interaction.webhook.editMessage).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledTimes(1);
  expect(client.logger.error).not.toHaveBeenCalled();
});

test('publishes the info embed after the dispatcher defers the command', async () => {
  const editMessage = mock(async (_message: string, _payload: MessagePayload) => ({id: 'response'}));
  const client = Object.assign(new Client({intents: []}), {
    logger: {warn: mock(), error: mock(), debug: mock()},
    user: {username: 'NM', displayAvatarURL: () => 'https://example.com/avatar.png'},
    commands: new Map([['info', infoCommand]]),
    getStats: () => ({guilds: 42, users: 100, activePlayers: 3, memoryUsage: 20, cpuUsage: 1}),
  });
  const interaction: ChatInputCommandInteraction = Object.assign(Object.create(ChatInputCommandInteraction.prototype), {
    id: `info-${++counter}`,
    client,
    commandName: 'info',
    commandType: ApplicationCommandType.ChatInput,
    type: InteractionType.ApplicationCommand,
    applicationId: 'application',
    token: 'test-token',
    memberPermissions: new PermissionsBitField(PermissionsBitField.Flags.Administrator),
    deferred: false,
    replied: false,
    ephemeral: null,
    webhook: {client, editMessage},
  });
  Object.defineProperties(interaction, {
    guild: {value: {id: 'guild'}},
    channel: {value: {isSendable: () => true}},
  });
  spyOn(client.rest, 'post').mockResolvedValue({});

  await event.execute(interaction);

  expect(interaction.deferred).toBe(true);
  const body = editMessage.mock.calls[0]?.[1].body;
  const embeds = body && 'embeds' in body ? body.embeds : undefined;
  expect(embeds?.[0]?.fields).toEqual(expect.arrayContaining([{name: '📊 서버 수', value: '42개', inline: true}]));
});
