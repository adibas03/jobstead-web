import MarkdownIt from 'markdown-it';

/**
 * Standard markdown, default element styling (brief §7). Raw HTML is off, so
 * nothing the model returns can inject markup. Images are disabled too: a
 * reply (or a prompt-injected posting) can't make the browser load a remote
 * URL. Links open in a new tab without a referrer.
 */
const md = new MarkdownIt({ html: false, linkify: true, typographer: false });
md.disable('image');

const base = md.renderer.rules.link_open ?? ((t, i, o, _e, self) => self.renderToken(t, i, o));
md.renderer.rules.link_open = (tokens, idx, opts, env, self) => {
  tokens[idx].attrSet('target', '_blank');
  tokens[idx].attrSet('rel', 'noopener noreferrer nofollow');
  return base(tokens, idx, opts, env, self);
};

export const renderMarkdown = (s: string) => md.render(s);
