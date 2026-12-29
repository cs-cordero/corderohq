# The image of the render Lambda. Each Playwright version carries one Chromium version, so a new version in
# requirements.txt also brings the security fixes of Chromium.
FROM public.ecr.aws/lambda/python:3.13

# The libraries and the fonts that Chromium needs. Amazon Linux does not carry them by default.
RUN dnf install -y \
        alsa-lib at-spi2-atk at-spi2-core atk cairo cups-libs dbus-libs expat libatomic libdrm libX11 libxcb \
        libXcomposite libXdamage libXext libXfixes libxkbcommon libXrandr mesa-libgbm nspr nss pango \
        fontconfig dejavu-sans-fonts google-noto-emoji-color-fonts \
        liberation-mono-fonts liberation-sans-fonts liberation-serif-fonts \
    && dnf clean all

# Lambda runs the function as a user that is not root, so the browser must be outside the home of root.
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt \
    && playwright install --only-shell chromium \
    && chmod -R a+rX /opt/browsers

# Playwright then writes the messages of Chromium to the log. Without them, a crash gives no reason.
ENV DEBUG=pw:browser

COPY render_handler.py ${LAMBDA_TASK_ROOT}/
CMD ["render_handler.render"]
