FROM coturn/coturn:4.6

# Configuração gerada na inicialização a partir de variáveis de ambiente.
# Nenhum segredo fica na imagem nem no repositório.
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
COPY scripts/healthcheck.sh /usr/local/bin/healthcheck.sh
USER root
RUN chmod +x /usr/local/bin/entrypoint.sh /usr/local/bin/healthcheck.sh
USER nobody

EXPOSE 3478/udp 3478/tcp 5349/tcp

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["/usr/local/bin/healthcheck.sh"]

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
