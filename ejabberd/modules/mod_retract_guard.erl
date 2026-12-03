%% Only the author of a message may retract it (XEP-0424).
%% mod_mam deletes every archive row matching owner, peer and message id
%% without checking who wrote it; this hook runs before mod_mam and drops
%% retractions that would remove somebody else's message.
-module(mod_retract_guard).
-behaviour(gen_mod).

-export([start/2, stop/1, reload/3, depends/2, mod_options/1, mod_doc/0]).
-export([user_send_packet/1]).

-include_lib("xmpp/include/xmpp.hrl").
-include("logger.hrl").
-include("ejabberd_sql_pt.hrl").

start(Host, _Opts) ->
    ejabberd_hooks:add(user_send_packet, Host, ?MODULE, user_send_packet, 80).

stop(Host) ->
    ejabberd_hooks:delete(user_send_packet, Host, ?MODULE, user_send_packet, 80).

reload(_Host, _NewOpts, _OldOpts) -> ok.

depends(_Host, _Opts) -> [{mod_mam, hard}].

mod_options(_Host) -> [].

mod_doc() -> #{desc => <<"Only the author may retract a message">>}.

user_send_packet({#message{to = To} = Pkt, #{jid := JID} = State}) ->
    case retract_ids(Pkt) of
        [] ->
            {Pkt, State};
        Ids ->
            case lists:all(fun(Id) -> allowed(Pkt, Id, JID, To) end, Ids) of
                true ->
                    {Pkt, State};
                false ->
                    ?WARNING_MSG("Rejected retraction from ~ts to ~ts",
                                 [jid:encode(JID), jid:encode(To)]),
                    Error = xmpp:err_not_allowed(<<"Only the author may retract a message">>, <<"en">>),
                    ejabberd_router:route_error(xmpp:set_from_to(Pkt, JID, To), Error),
                    {stop, {drop, State}}
            end
    end;
user_send_packet(Acc) ->
    Acc.

retract_ids(Pkt) ->
    [Id || #message_retract{id = Id} <- xmpp:get_subtags(Pkt, #message_retract{}), Id /= <<"">>].

allowed(#message{type = Type}, Id, #jid{lserver = Server} = From, #jid{lserver = ToServer} = To) ->
    case ToServer of
        Server ->
            only_authored_by(From, From#jid.luser, Server, To, Id)
                andalso only_authored_by(From, To#jid.luser, Server, From, Id);
        _ ->
            Type =:= groupchat andalso To#jid.lresource =:= <<"">>
    end.

only_authored_by(Author, Owner, Server, Peer, Id) ->
    BarePeer = jid:encode(jid:tolower(jid:remove_resource(Peer))),
    case ejabberd_sql:sql_query(
           Server,
           ?SQL("select @(xml)s from archive"
                " where username=%(Owner)s and %(Server)H"
                " and bare_peer=%(BarePeer)s and origin_id=%(Id)s")) of
        {selected, Rows} ->
            lists:all(fun({Xml}) -> written_by(Author, Xml) end, Rows);
        Other ->
            ?ERROR_MSG("Retraction check failed: ~p", [Other]),
            false
    end.

written_by(Author, Xml) ->
    case fxml_stream:parse_element(Xml) of
        {error, _} ->
            false;
        Element ->
            try jid:decode(fxml:get_tag_attr_s(<<"from">>, Element)) of
                From -> jid:remove_resource(jid:tolower(From)) =:= jid:remove_resource(jid:tolower(Author))
            catch
                _:_ -> false
            end
    end.
