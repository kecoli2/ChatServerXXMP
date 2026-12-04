%% One push per group message for offline subscribers.
%% With mod_mam user_mucsub_from_muc_archive the subscriber copy is not stored:
%% mod_mam runs store_mam_message (mod_push notifies there) but its own handler
%% returns 'ok' instead of the packet, so the caller never marks the message as
%% archived and mod_push notifies again on offline storage and on stream
%% management resend. Ending the hook with the packet, after mod_push and before
%% mod_mam, keeps those later paths quiet without storing anything.
-module(mod_mucsub_push_once).
-behaviour(gen_mod).

-export([start/2, stop/1, reload/3, depends/2, mod_options/1, mod_doc/0]).
-export([store_mam_message/8]).

start(Host, _Opts) ->
    ejabberd_hooks:add(store_mam_message, Host, ?MODULE, store_mam_message, 99).

stop(Host) ->
    ejabberd_hooks:delete(store_mam_message, Host, ?MODULE, store_mam_message, 99).

reload(_Host, _NewOpts, _OldOpts) -> ok.

depends(_Host, _Opts) -> [{mod_mam, hard}].

mod_options(_Host) -> [].

mod_doc() -> #{desc => <<"Single push for offline MUC/Sub subscribers">>}.

store_mam_message(Pkt, _LUser, _LServer, _Peer, _Nick, chat, _Dir, true) ->
    {stop, Pkt};
store_mam_message(Pkt, _LUser, _LServer, _Peer, _Nick, _Type, _Dir, _InMucMam) ->
    Pkt.
