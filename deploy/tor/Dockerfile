# Tor, installed once here instead of at every start, and never run as root.
FROM alpine:3.21
RUN apk add --no-cache tor && mkdir -p /var/lib/tor && chown tor /var/lib/tor && chmod 700 /var/lib/tor
USER tor
CMD ["tor", "-f", "/etc/tor/torrc"]
