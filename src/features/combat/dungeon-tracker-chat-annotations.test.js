import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('./dungeon-tracker-storage.js', () => ({ default: {} }));
vi.mock('./dungeon-tracker.js', () => ({ default: {} }));
vi.mock('../../core/config.js', () => ({ default: {} }));
vi.mock('../../core/data-manager.js', () => ({ default: {} }));
vi.mock('../../core/dom-observer.js', () => ({ default: {} }));

const { default: annotations } = await import('./dungeon-tracker-chat-annotations.js');

/** Chat message stand-in that counts how often its text is read */
function createMessage(text) {
    const message = {
        dataset: {},
        reads: 0,
        textNode: { data: text },
        contains: (node) => node === message.textNode,
        get textContent() {
            message.reads++;
            return message.textNode.data;
        },
    };
    return message;
}

let messages;
vi.stubGlobal('NodeFilter', { SHOW_TEXT: 4 });
vi.stubGlobal('document', {
    querySelectorAll: () => messages,
    createTreeWalker: (node) => ({ lastChild: () => node.textNode }),
});

describe('extractChatEvents', () => {
    beforeEach(() => {
        messages = [
            createMessage('[12/27 10:00:00] Battle started: Chimerical Den]'),
            createMessage('[12/27 10:00:05] Pal: hello'),
            createMessage('[12/27 10:10:00] Party failed on wave 12'),
        ];
    });

    test('reads ordinary chat once but keeps returning dungeon events', () => {
        const first = annotations.extractChatEvents();
        const second = annotations.extractChatEvents();

        expect(first.map((e) => e.type)).toEqual(['battle_start', 'fail']);
        expect(second).toEqual(first);
        expect(messages[1].reads).toBe(1);
    });

    test('reads a message again when its text was replaced', () => {
        annotations.extractChatEvents();
        messages[1].textNode.data = '[12/27 10:05:00] Battle ended: Chimerical Den';
        messages[2].textNode = { data: '[12/27 10:10:00] Pal: bye' };
        expect(annotations.extractChatEvents().map((e) => e.type)).toEqual(['battle_start', 'cancel']);

        messages[2].textNode = { data: '[12/27 10:11:00] Party failed on wave 3' };
        expect(annotations.extractChatEvents().map((e) => e.type)).toEqual(['battle_start', 'cancel', 'fail']);
    });
});
