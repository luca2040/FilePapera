// A simulation of moving air with smoke in it, that runs on the graphics card (WebGL 2).
// Speed, pressure and smoke are images, and every step draws the new ones from the old ones.
// What it does and when is decided in smoke.js

// From the best to the lightest: height of the grids, and steps to compute the pressure
const SMOKE_QUALITIES = [
  { air: 160, dye: 720, iterations: 18 },
  { air: 112, dye: 480, iterations: 14 },
  { air: 80, dye: 320, iterations: 10 },
];

class SmokeSimulation {
  // Throws an error if the browser can't run it, or could only do it without a graphics card
  constructor(canvas, background) {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      powerPreference: "low-power",
      failIfMajorPerformanceCaveat: true,
    });
    if (!gl) throw new Error("WebGL 2 is not available");
    // The images need numbers with decimals, also negative
    if (!gl.getExtension("EXT_color_buffer_float") && !gl.getExtension("EXT_color_buffer_half_float")) {
      throw new Error("WebGL can't draw on images with decimals");
    }

    this.gl = gl;
    this.canvas = canvas;
    this.background = background;
    this.time = Math.random() * 500; // To not always start in the same way
    this.programs = Object.fromEntries(
      Object.entries(SMOKE_SHADERS).map(([name, source]) => [name, this.createProgram(source)])
    );
    this.figureShape = this.createFigure();
  }

  createProgram(source) {
    const { gl } = this;
    const program = gl.createProgram();
    for (const [type, code] of [
      [gl.VERTEX_SHADER, SMOKE_VERTEX_SHADER],
      [gl.FRAGMENT_SHADER, SMOKE_HEADER + source],
    ]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        throw new Error(gl.getShaderInfoLog(shader));
      }
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) ?? "WebGL was interrupted");
    }

    const uniforms = {};
    for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
      const { name } = gl.getActiveUniform(program, i);
      uniforms[name.replace("[0]", "")] = gl.getUniformLocation(program, name);
    }
    return { program, uniforms };
  }

  createTexture() {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    for (const [option, value] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ]) {
      gl.texParameteri(gl.TEXTURE_2D, option, value);
    }
    return texture;
  }

  createFigure() {
    const { gl } = this;
    const texture = this.createTexture();
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, drawSmokeFigure());
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    return texture;
  }

  // Something to draw on
  createTarget(height, format) {
    const { gl } = this;
    const width = Math.max(1, Math.round(height * this.aspect));
    const texture = this.createTexture();
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);

    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return { texture, framebuffer, width, height };
  }

  deleteTarget({ texture, framebuffer }) {
    this.gl.deleteTexture(texture);
    this.gl.deleteFramebuffer(framebuffer);
  }

  // The smoke that is already there stays
  resize(width, height, { air, dye, iterations }) {
    const { gl } = this;
    const old = this.targets;
    this.canvas.width = width;
    this.canvas.height = height;
    this.aspect = width / height;
    this.iterations = iterations;

    const dyeHeight = Math.min(dye, height);
    this.targets = {
      velocity: this.createTarget(air, gl.RG16F),
      nextVelocity: this.createTarget(air, gl.RG16F),
      dye: this.createTarget(dyeHeight, gl.RGBA16F),
      nextDye: this.createTarget(dyeHeight, gl.RGBA16F),
      pressure: this.createTarget(air, gl.R16F),
      nextPressure: this.createTarget(air, gl.R16F),
      curl: this.createTarget(air, gl.R16F),
      divergence: this.createTarget(air, gl.R16F),
    };

    if (!old) return;
    for (const name of ["velocity", "dye"]) {
      this.draw("copy", this.targets[name], { source: old[name] });
    }
    Object.values(old).forEach((target) => this.deleteTarget(target));
  }

  // Runs a shader on every cell of the target, or of the page without one
  draw(name, target, values, texelOf = target) {
    const { gl } = this;
    const { program, uniforms } = this.programs[name];
    const { width, height } = target ?? this.canvas;
    let unit = 0;

    gl.useProgram(program);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target?.framebuffer ?? null);
    gl.viewport(0, 0, width, height);

    const all = {
      texel: [1 / texelOf.width, 1 / texelOf.height],
      aspect: this.aspect,
      dt: this.dt,
      time: this.time,
      ...values,
    };
    for (const [key, value] of Object.entries(all)) {
      const location = uniforms[key];
      if (!location) continue; // Not every shader uses all of them

      if (typeof value === "number") gl.uniform1f(location, value);
      else if (value instanceof Float32Array) gl.uniform4fv(location, value);
      else if (Array.isArray(value)) gl[`uniform${value.length}fv`](location, value);
      else {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, value.texture);
        gl.uniform1i(location, unit++);
      }
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // Like draw(), for the images that are computed from their own old value
  update(shader, name, values) {
    const { targets } = this;
    const next = `next${name[0].toUpperCase()}${name.slice(1)}`;
    this.draw(shader, targets[next], { ...values, [name]: targets[name] });
    [targets[name], targets[next]] = [targets[next], targets[name]];
  }

  // Moves the simulation forward. input: the values for the shaders, see getSmokeInput()
  step(dt, input) {
    const { targets } = this;
    this.dt = dt;
    this.time += dt;
    const values = { ...input, figureShape: { texture: this.figureShape } };

    this.draw("curl", targets.curl, { velocity: targets.velocity });
    this.update("forces", "velocity", { ...values, curl: targets.curl, dye: targets.dye });
    this.draw("divergence", targets.divergence, { velocity: targets.velocity });
    for (let i = 0; i < this.iterations; i++) {
      this.update("pressure", "pressure", { divergence: targets.divergence });
    }
    this.update("project", "velocity", { pressure: targets.pressure });
    this.update("moveVelocity", "velocity", {});
    this.update("moveDye", "dye", { ...values, velocity: targets.velocity });
  }

  // strength: of the smoke that is always there. eventStrength: of the other one
  show(strength, eventStrength) {
    const { dye } = this.targets;
    this.draw("show", null, { dye, strength, eventStrength, background: this.background }, dye);
  }
}
