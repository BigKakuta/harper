import {
	applySuggestion,
	getCMRoot,
	isFormEl,
	isVisible,
	type LintFramework,
	type UnpackedLintGroups,
} from 'lint-framework';
import ProtocolClient from '../ProtocolClient';
import { type AutoApplyMode, autoApplyMode } from '../protocol';

const PAUSE_MS = 400;

// Only edit a single text run. Replacing a selection across formatting boundaries
// can silently flatten markup or delete embedded content.
function readEditor() {
	const active = document.activeElement;
	if (!(active instanceof HTMLElement) || !document.hasFocus()) return null;

	if (isFormEl(active)) {
		const caret = active.selectionStart;
		if (
			active.disabled ||
			active.readOnly ||
			(active instanceof HTMLInputElement && active.type !== 'text') ||
			caret == null ||
			caret !== active.selectionEnd
		) {
			return null;
		}
		return {
			node: active,
			text: active.value,
			caret,
			select: (start: number, end: number) => active.setSelectionRange(start, end),
		};
	}

	const selection = document.getSelection();
	const node = selection?.focusNode;
	if (
		!active.isContentEditable ||
		!selection?.isCollapsed ||
		!(node instanceof Text) ||
		!active.contains(node) ||
		getCMRoot(active)
	) {
		return null;
	}

	return {
		node,
		text: node.data,
		caret: selection.focusOffset,
		select: (start: number, end: number) => selection.setBaseAndExtent(node, start, node, end),
	};
}

type Editor = NonNullable<ReturnType<typeof readEditor>>;

function correct(
	editor: Editor,
	groups: UnpackedLintGroups,
	mode: AutoApplyMode,
	from: number,
	offset: number,
) {
	const { text, caret, node } = editor;
	// A paused word may still be in progress. Never replace a fragment of it.
	let start = caret;
	while (start > from && /[\p{L}\p{M}\p{N}'’-]/u.test(text[start - 1])) start--;
	let end = 0;
	let updated = text;

	// Work backwards so offsets stay valid, then make one undoable browser edit.
	for (const lint of Object.values(groups)
		.flat()
		.sort((a, b) => b.span.start - a.span.start)) {
		const suggestion = lint.suggestions[0];
		if (!suggestion || (mode === 'single' && lint.suggestions.length !== 1)) continue;
		const span = { start: lint.span.start - offset, end: lint.span.end - offset };
		if (
			span.start < from ||
			span.end > start ||
			span.start >= span.end ||
			text.slice(span.start, span.end) !== lint.problem_text
		) {
			continue;
		}
		updated = applySuggestion(updated, span, suggestion);
		start = span.start;
		end = Math.max(end, span.end);
	}
	if (updated === text) return;
	if (isFormEl(node) && node.maxLength >= 0 && updated.length > node.maxLength) return;

	const delta = updated.length - text.length;
	editor.select(start, end);
	// Use a native edit to notify the host editor and preserve the browser's undo stack.
	const applied = document.execCommand('insertText', false, updated.slice(start, end + delta));
	const current = readEditor();
	if (current?.node === node && current.text === updated) {
		current.select(caret + delta, caret + delta);
	} else if (!applied && node.isConnected && (isFormEl(node) ? node.value : node.data) === text) {
		editor.select(caret, caret);
	}
}

export default function setupAutoApply(framework: LintFramework) {
	let mode: AutoApplyMode | undefined;
	let pending: { editor: Editor; from: number; readyAt: number } | undefined;
	let timer: number | undefined;
	let applying = false;

	function cancel() {
		window.clearTimeout(timer);
		pending = undefined;
	}

	void ProtocolClient.getAutoApplyMode()
		.then((value) => {
			mode ??= value;
		})
		.catch(() => {
			mode ??= 'off';
		});
	chrome.storage.onChanged.addListener((changes, area) => {
		if (area !== 'local') return;
		if (changes.autoApplyMode) mode = autoApplyMode(changes.autoApplyMode.newValue);
		else if (mode === 'off') return;
		// In particular, never reuse suggestions cached before a site or rule was disabled.
		ProtocolClient.clearLintCache();
		cancel();
	});

	document.addEventListener('focusout', cancel, true);
	document.addEventListener('compositionstart', cancel, true);
	document.addEventListener(
		'input',
		(event) => {
			const previous = pending;
			cancel();
			if (
				mode === 'off' ||
				applying ||
				!event.isTrusted ||
				!(event instanceof InputEvent) ||
				event.isComposing ||
				!event.inputType.startsWith('insert')
			) {
				return;
			}
			const editor = readEditor();
			if (!editor || (isFormEl(editor.node) && !framework.hasTarget(editor.node))) return;

			// Include the sentence being typed so context can fix earlier words (e.g. "an test").
			const before = editor.text.slice(0, Math.max(0, editor.caret - (event.data?.length ?? 0)));
			const from =
				previous?.editor.node === editor.node
					? previous.from
					: Math.max(
							before.lastIndexOf('\n'),
							before.lastIndexOf('. '),
							before.lastIndexOf('! '),
							before.lastIndexOf('? '),
						) + 1;
			pending = { editor, from, readyAt: Date.now() + PAUSE_MS };
		},
		true,
	);

	return (target: HTMLElement, source: string, groups: UnpackedLintGroups) => {
		if (!pending || !mode || mode === 'off' || !target.contains(pending.editor.node)) return;
		const activeMode = mode;
		const { editor, from, readyAt } = pending;
		const { node, text, caret } = editor;
		const offset = isFormEl(node) ? 0 : source.indexOf(text);
		// In rich text, only use offsets we can map to one unambiguous text node.
		if (isFormEl(node) ? source !== text : offset < 0 || source.lastIndexOf(text) !== offset) {
			return;
		}

		window.clearTimeout(timer);
		timer = window.setTimeout(
			() => {
				cancel();
				const current = readEditor();
				if (
					current?.node !== node ||
					current.caret !== caret ||
					current.text !== text ||
					!framework.hasTarget(target) ||
					!target.contains(node) ||
					!isVisible(target) ||
					(isFormEl(target) ? target.value : target.innerText) !== source
				) {
					return;
				}
				applying = true;
				try {
					correct(current, groups, activeMode, from, offset);
				} finally {
					applying = false;
				}
			},
			Math.max(0, readyAt - Date.now()),
		);
	};
}
