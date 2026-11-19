FROM python:3.12-slim
WORKDIR /app
COPY server.py prediction.py ./
COPY web ./web
RUN mkdir -p /app/data && useradd -m appuser && chown -R appuser:appuser /app
USER appuser
EXPOSE 8000
# The container must listen on its interface; Compose publishes it only on localhost.
CMD ["python", "-c", "from server import init_db, Handler, ThreadingHTTPServer; init_db(); ThreadingHTTPServer(('0.0.0.0',8000),Handler).serve_forever()"]
