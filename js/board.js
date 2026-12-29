/* PROJECT TRITON - board.js
 * Pure Tetris + glyph-combo logic for window.Triton. ES5 (var/function), no DOM,
 * timers, randomness, fetch or console. Grid: grid[r][c], r 0..ROWS-1, c 0..COLS-1.
 * A cell is null or an object {t: <tetromino letter>, glyph: <'VOLT'|'HEAT'|'CRYO'|'VIRUS'|'NULL'>}.
 */
var root = window.Triton = window.Triton || {};

(function () {

  var COLS = Triton.CONFIG.COLS;
  var ROWS = Triton.CONFIG.ROWS;
  var DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];

  root.Board = {

    createGrid: function () {
      var g = [];
      for (var r = 0; r < ROWS; r++) {
        g[r] = [];
        for (var c = 0; c < COLS; c++) g[r][c] = null;
      }
      return g;
    },

    collides: function (grid, cells) {
      for (var i = 0; i < cells.length; i++) {
        var r = cells[i].r, c = cells[i].c;
        if (c < 0 || c >= COLS || r >= ROWS) return true;
        if (r >= 0 && grid[r][c] !== null) return true;
      }
      return false;
    },

    scanGlyphs: function (grid) {
      var visited = {}, comps = [], key = function (r, c) { return r + "," + c; };
      for (var r = 0; r < ROWS; r++) {
        for (var c = 0; c < COLS; c++) {
          var cell = grid[r][c];
          if (!cell || cell.glyph === "NULL") continue;
          if (key(r, c) in visited) continue;
          var glyph = cell.glyph;
          var stack = [{ r: r, c: c }];
          visited[key(r, c)] = true;
          var group = [];
          while (stack.length) {
            var cur = stack.pop();
            group.push(cur);
            for (var d = 0; d < DIRS.length; d++) {
              var nr = cur.r + DIRS[d][0], nc = cur.c + DIRS[d][1];
              if (nr < 0 || nr >= ROWS || nc < 0 || nc >= COLS) continue;
              var ncell = grid[nr][nc];
              if (!ncell || ncell.glyph === "NULL") continue;
              if (ncell.glyph !== glyph) continue;
              var nk = key(nr, nc);
              if (nk in visited) continue;
              visited[nk] = true;
              stack.push({ r: nr, c: nc });
            }
          }
          group.sort(function (a, b) { return a.r - b.r || a.c - b.c; });
          // CONFIG read live so tuning the trigger never needs an engine restart
          if (group.length >= root.CONFIG.GLYPH_TRIGGER_SIZE) comps.push({ glyph: glyph, cells: group });
        }
      }
      return comps;
    },

    effectArea: function (grid, glyph, cells) {
      if (glyph === "VOLT") {
        var rows = [];
        for (var i = 0; i < cells.length; i++) {
          var rr = cells[i].r;
          if (rows.indexOf(rr) < 0) rows.push(rr);
        }
        var area = [];
        for (var ri = 0; ri < rows.length; ri++) {
          var r = rows[ri];
          for (var c = 0; c < COLS; c++) {
            if (grid[r][c] !== null) area.push({ r: r, c: c });
          }
        }
        return { cells: area, converted: [] };
      }

      if (glyph === "HEAT") {
        var area = [], seen = {};
        for (var i = 0; i < cells.length; i++) {
          var r = cells[i].r, c = cells[i].c;
          for (var dr = -1; dr <= 1; dr++) {
            for (var dc = -1; dc <= 1; dc++) {
              var nr = r + dr, nc = c + dc;
              if (nr < 0 || nr >= ROWS || nc < 0 || nc >= COLS) continue;
              if (grid[nr][nc] === null) continue;
              var k = nr + "," + nc;
              if (k in seen) continue;
              seen[k] = true;
              area.push({ r: nr, c: nc });
            }
          }
        }
        return { cells: area, converted: [] };
      }

      if (glyph === "VIRUS") {
        var converted = [], cseen = {};
        for (var i = 0; i < cells.length; i++) {
          var r = cells[i].r, c = cells[i].c;
          for (var d = 0; d < DIRS.length; d++) {
            var nr = r + DIRS[d][0], nc = c + DIRS[d][1];
            if (nr < 0 || nr >= ROWS || nc < 0 || nc >= COLS) continue;
            var ncell = grid[nr][nc];
            if (!ncell || ncell.glyph === "VIRUS") continue;
            var k = nr + "," + nc;
            if (k in cseen) continue;
            cseen[k] = true;
            converted.push({ r: nr, c: nc });
            grid[nr][nc].glyph = "VIRUS";
          }
        }
        var area = dedup(cells.concat(converted));
        return { cells: area, converted: converted };
      }

      var area = dedup(cells);
      return { cells: area, converted: [] };
    },

    clearCells: function (grid, cells) {
      var cleared = 0, seen = {};
      for (var i = 0; i < cells.length; i++) {
        var r = cells[i].r, c = cells[i].c, k = r + "," + c;
        if (k in seen) continue;
        seen[k] = true;
        if (r < 0 || r >= ROWS || c < 0 || c >= COLS) continue;
        if (grid[r][c] === null) continue;
        grid[r][c] = null;
        cleared++;
      }
      return cleared;
    },

    columnCollapse: function (grid) {
      // Candy-gravity: remaining cells sink to the BOTTOM of their column,
      // order preserved. (Pre-2026-12-20 this wrote top-down and hoisted
      // cells to the ceiling — the "stuck fragment at the top" bug.)
      for (var c = 0; c < COLS; c++) {
        var col = [];
        for (var r = 0; r < ROWS; r++) {
          if (grid[r][c] !== null) col.push(grid[r][c]);
        }
        var n = col.length;
        for (var r = 0; r < ROWS; r++) {
          grid[r][c] = (r >= ROWS - n) ? col[r - (ROWS - n)] : null;
        }
      }
    },

    fullRows: function (grid) {
      var full = [];
      for (var r = 0; r < ROWS; r++) {
        var all = true;
        for (var c = 0; c < COLS; c++) {
          if (grid[r][c] === null) { all = false; break; }
        }
        if (all) full.push(r);
      }
      return full;
    },

    rowGravity: function (grid, rows) {
      var keep = [];
      for (var r = 0; r < ROWS; r++) {
        if (rows.indexOf(r) < 0) keep.push(grid[r]);
      }
      var empty = [];
      for (var r = 0; r < ROWS - keep.length; r++) {
        var er = [];
        for (var c2 = 0; c2 < COLS; c2++) er.push(null);
        empty.push(er);
      }
      for (var r = 0; r < ROWS; r++) {
        if (r < empty.length) grid[r] = empty[r];
        else grid[r] = keep[r - empty.length];
      }
    },

    clearRows: function (grid, rows) {
      root.Board.rowGravity(grid, rows);
      return rows.length;
    }

  };

  function dedup(cells) {
    var out = [], seen = {};
    for (var i = 0; i < cells.length; i++) {
      var k = cells[i].r + "," + cells[i].c;
      if (k in seen) continue;
      seen[k] = true;
      out.push(cells[i]);
    }
    return out;
  }

})();
