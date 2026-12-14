import MarkdownIt from 'markdown-it';

/**
 * Standard markdown, default element styling (brief §7). Raw HTML is off, so
 * nothing the model returns can inject markup. Images are disabled too: a
 * reply (or a prompt-injected posting) can't make the browser load a remote
 * URL. Links open in a new tab without a referrer.
 */
export const md = new MarkdownIt({ html: false, linkify: true, typographer: false });
md.disable('image');

// Auto-linking treats any two-letter country code as a domain, so "B.Sc."
// became a link to http://B.Sc. Undo an auto-link written without a scheme
// whose host has capitals: typed web addresses are lowercase, abbreviations aren't.
md.core.ruler.after('linkify', 'no-abbreviation-links', (state) => {
  for (const block of state.tokens) {
    const kids = block.children;
    if (block.type !== 'inline' || !kids) continue;
    for (let i = kids.length - 3; i >= 0; i--) {
      const [open, text, close] = [kids[i], kids[i + 1], kids[i + 2]];
      if (open.type !== 'link_open' || open.markup !== 'linkify' || close.type !== 'link_close' || text.type !== 'text') continue;
      const host = text.content.split(/[/?#]/)[0];
      if (!/^[a-z][a-z0-9+.-]*:/i.test(text.content) && !host.includes('@') && /[A-Z]/.test(host)) kids.splice(i, 3, text);
    }
  }
});

const base = md.renderer.rules.link_open ?? ((t, i, o, _e, self) => self.renderToken(t, i, o));
md.renderer.rules.link_open = (tokens, idx, opts, env, self) => {
  tokens[idx].attrSet('target', '_blank');
  tokens[idx].attrSet('rel', 'noopener noreferrer nofollow');
  return base(tokens, idx, opts, env, self);
};

export const renderMarkdown = (s: string) => md.render(s);
