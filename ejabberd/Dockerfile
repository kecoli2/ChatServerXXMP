FROM ghcr.io/processone/ejabberd@sha256:1842577c33c8088ea15a2a7f940a7b8ffcfb09a4d1c0e713caf03df663f3b069

USER root
COPY modules/ /tmp/modules/
RUN set -e; \
    root=$(echo /opt/ejabberd-*); app=$(echo $root/lib/ejabberd-*); erts=$(echo $root/erts-*); rel=$(echo $root/releases/2*); \
    for src in /tmp/modules/*.erl; do \
      $erts/bin/erl -boot $rel/start_clean -boot_var RELEASE_LIB $root/lib -noshell -pa $root/lib/*/ebin \
        -eval "case compile:file(\"$src\", [report, warnings_as_errors, {outdir, \"$app/ebin\"}, {i, \"$app/include\"}]) of {ok, _} -> halt(0); _ -> halt(1) end."; \
      test -f $app/ebin/$(basename $src .erl).beam; \
    done; \
    rm -rf /tmp/modules
USER ejabberd
