// S0-2 probe, Client half (plain JS, loader-envelope format, react from the module table).
// U8: calls the Host Remote `aiNodeProbe/ping` through the low-level `ctx.connection.rpc.call`
// because a third-party Client cannot `$mount` a generated contribution. Click the button under
// the composer and read the result text.
window.__ModuleLoader__.load({
  id: '@local/ai-node-probe',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    return {
      inject: ['slots', 'connection'],
      apply(ctx) {
        function ProbeRpcButton() {
          const [text, setText] = React.useState('probe: ping Host via rpc');
          const onClick = async () => {
            setText('calling…');
            try {
              const result = await ctx.connection.rpc.call('/api', 'aiNodeProbe/ping', { args: { text: 'hello-from-client' } }, new AbortController().signal);
              setText('ok: ' + JSON.stringify(result).slice(0, 400));
            } catch (error) {
              setText('err: ' + String((error && error.message) || error));
            }
          };
          return h('button', { type: 'button', onClick: onClick, 'data-ai-node-probe': 'rpc', title: 'S0-2 U8 probe' }, text);
        }
        ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register({ name: 'conversation.composer.dock', id: 'ai-node-probe-rpc', order: 60 }, ProbeRpcButton));
      },
    };
  },
});
