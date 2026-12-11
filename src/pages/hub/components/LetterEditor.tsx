import { useEffect, useRef } from 'react';
import { useEditor, EditorContent, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import type { Editor } from '@tiptap/core';
import { bodyToHtml, docToBody, looksLikeMarkdown } from '@/lib/emailBody';

// A small email-builder style editor for HR letters and the replies to them.
// Stores the light markup in supabase/functions/_shared/emailBody.ts
// (## heading, - list, **bold**), so emails render it the same way.

function Toolbar({ editor }: { editor: Editor }) {
  const s = useEditorState({
    editor,
    selector: ({ editor }: { editor: Editor }) => ({
      heading: editor.isActive('heading'),
      bold: editor.isActive('bold'),
      italic: editor.isActive('italic'),
      bullet: editor.isActive('bulletList'),
      ordered: editor.isActive('orderedList'),
      canUndo: editor.can().undo(),
      canRedo: editor.can().redo(),
    }),
  });
  const tools: Array<{ icon: string; title: string; active?: boolean; disabled?: boolean; run: () => void } | 'sep'> = [
    { icon: 'ri-arrow-go-back-line', title: 'Undo (⌘Z)', disabled: !s?.canUndo, run: () => editor.chain().focus().undo().run() },
    { icon: 'ri-arrow-go-forward-line', title: 'Redo (⇧⌘Z)', disabled: !s?.canRedo, run: () => editor.chain().focus().redo().run() },
    'sep',
    { icon: 'ri-heading', title: 'Heading', active: s?.heading, run: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
    { icon: 'ri-bold', title: 'Bold (⌘B)', active: s?.bold, run: () => editor.chain().focus().toggleBold().run() },
    { icon: 'ri-italic', title: 'Italic (⌘I)', active: s?.italic, run: () => editor.chain().focus().toggleItalic().run() },
    'sep',
    { icon: 'ri-list-unordered', title: 'Bullet list', active: s?.bullet, run: () => editor.chain().focus().toggleBulletList().run() },
    { icon: 'ri-list-ordered', title: 'Numbered list', active: s?.ordered, run: () => editor.chain().focus().toggleOrderedList().run() },
    { icon: 'ri-separator', title: 'Divider', run: () => editor.chain().focus().setHorizontalRule().run() },
  ];
  return (
    <div className="sticky top-0 z-10 flex flex-wrap items-center gap-0.5 px-2 py-1.5 border-b border-gray-100 bg-white rounded-t-xl">
      {tools.map((t, i) => t === 'sep'
        ? <div key={i} className="w-px h-5 bg-gray-200 mx-1" />
        : (
          <button key={t.title} type="button" title={t.title} aria-label={t.title} aria-pressed={t.active ?? undefined} disabled={t.disabled}
            onMouseDown={e => { e.preventDefault(); t.run(); }}
            onClick={e => { if (e.detail === 0) t.run(); /* keyboard: Enter/Space */ }}
            className={`w-9 h-9 flex items-center justify-center rounded-lg text-[17px] cursor-pointer transition-colors disabled:opacity-30 disabled:cursor-default ${t.active ? 'bg-gray-900 text-white' : 'text-gray-500 hover:text-gray-900 hover:bg-gray-100'}`}>
            <i className={t.icon} />
          </button>
        ))}
    </div>
  );
}

export default function LetterEditor({ value, onChange, placeholder, minHeight = 320, bordered = true, autoFocus = false }: {
  value: string;
  onChange: (markup: string) => void;
  placeholder: string;
  minHeight?: number;
  bordered?: boolean;
  autoFocus?: boolean;
}) {
  const editorRef = useRef<Editor | null>(null);
  // The markup this editor last produced, so outside changes (a restored draft) can be told apart.
  const emitted = useRef(value);
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2] },
        blockquote: false, code: false, codeBlock: false, strike: false, underline: false, link: false,
      }),
      Placeholder.configure({ placeholder }),
    ],
    content: bodyToHtml(value),
    autofocus: autoFocus ? 'end' : false,
    editorProps: {
      // Markdown copied as plain text (ChatGPT, Claude, Notes) keeps its lists and headings.
      handlePaste: (_view, event) => {
        const data = event.clipboardData;
        if (!data || data.types.includes('text/html')) return false;
        const text = data.getData('text/plain');
        if (!text || !looksLikeMarkdown(text)) return false;
        editorRef.current?.chain().focus().insertContent(bodyToHtml(text)).run();
        return true;
      },
    },
    onUpdate: ({ editor }) => {
      const markup = docToBody(editor.getJSON());
      emitted.current = markup;
      onChange(markup);
    },
  });
  useEffect(() => { editorRef.current = editor; }, [editor]);

  // Tiptap only reads `content` once; load values set from outside, e.g. a saved draft.
  useEffect(() => {
    if (!editor || value === emitted.current) return;
    emitted.current = value;
    editor.commands.setContent(bodyToHtml(value), { emitUpdate: false });
  }, [editor, value]);

  return (
    <div className={bordered ? 'border border-gray-200 rounded-xl bg-white focus-within:border-gray-400 transition-colors' : ''}>
      {editor && <Toolbar editor={editor} />}
      <div className="px-5 py-4 cursor-text" onClick={() => editor?.chain().focus().run()}>
        <EditorContent editor={editor} className="email-canvas letter-canvas" style={{ ['--letter-min-h' as string]: `${minHeight}px` }} />
      </div>
    </div>
  );
}
