# Tor, installed once here instead of at every start, and never run as root.
FROM alpine:3.25@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
RUN apk add --no-cache tor && mkdir -p /var/lib/tor && chown tor /var/lib/tor && chmod 700 /var/lib/tor
USER tor
CMD ["tor", "-f", "/etc/tor/torrc"]
